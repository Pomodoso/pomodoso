use chrono::{Datelike, NaiveDate, NaiveDateTime, NaiveTime};
use serde::Deserialize;
use serde_json::Value;
use sqlx::PgConnection;
use uuid::Uuid;

use crate::error::{AppError, Result};

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Frequency {
    Daily,
    Weekly,
    Monthly,
    Yearly,
}

// Wire shape from @pomodoso/types RecurrenceRule. Calendar arithmetic is
// deliberately timezone-free after obtaining the account's wall clock.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Recurrence {
    freq: Frequency,
    start_date: NaiveDate,
    end_date: Option<NaiveDate>,
    interval: Option<f64>,
    carry_over: Option<bool>,
    time: Option<String>,
    weekdays: Option<Vec<u32>>,
    month_day: Option<u32>,
    year_month: Option<u32>,
    year_day: Option<u32>,
}

pub(super) async fn occurrence(
    conn: &mut PgConnection,
    user: Uuid,
    value: &Value,
) -> Result<NaiveDate> {
    let rule: Recurrence = serde_json::from_value(value.clone())
        .map_err(|_| AppError::Conflict("task_recurrence_invalid".into()))?;
    rule.active_occurrence(local_now(conn, user).await?)?
        .ok_or_else(|| AppError::Conflict("no_active_recurring_occurrence".into()))
}

pub(super) async fn local_now(conn: &mut PgConnection, user: Uuid) -> Result<NaiveDateTime> {
    Ok(sqlx::query_scalar!(
        r#"SELECT (clock_timestamp() AT TIME ZONE COALESCE((
                 SELECT zone.name FROM user_setting u
                 JOIN pg_timezone_names zone ON zone.name = u.value #>> '{}'
                 WHERE u.user_id = $1 AND u.key = 'timezone' AND u.deleted_at IS NULL
               ), 'UTC')) AS "local_now!""#,
        user,
    )
    .fetch_one(conn)
    .await?)
}

impl Recurrence {
    fn active_occurrence(&self, now: NaiveDateTime) -> Result<Option<NaiveDate>> {
        let at = self
            .time
            .as_deref()
            .map(|value| NaiveTime::parse_from_str(value, "%H:%M"))
            .transpose()
            .map_err(|_| AppError::Conflict("task_recurrence_invalid".into()))?;
        let today = now.date();
        if self.occurs_on(today) && at.is_none_or(|time| now.time() >= time) {
            return Ok(Some(today));
        }
        if self.carry_over == Some(false) {
            return Ok(None);
        }
        let mut date = today.pred_opt();
        // Same defensive look-back bound as the extension's activeOccurrence.
        for _ in 0..366 * 20 {
            let Some(day) = date.filter(|date| *date >= self.start_date) else {
                break;
            };
            if self.occurs_on(day) {
                return Ok(Some(day));
            }
            date = day.pred_opt();
        }
        Ok(None)
    }

    fn occurs_on(&self, date: NaiveDate) -> bool {
        if date < self.start_date || self.end_date.is_some_and(|end| date > end) {
            return false;
        }
        let n = self.interval.unwrap_or(1.0).floor().max(1.0) as i64;
        let days = (date - self.start_date).num_days();
        let years = i64::from(date.year() - self.start_date.year());
        match self.freq {
            Frequency::Daily => days % n == 0,
            Frequency::Weekly => {
                let weekday = date.weekday().num_days_from_sunday();
                let start_weekday = self.start_date.weekday().num_days_from_sunday();
                let weeks = (days + i64::from(start_weekday) - i64::from(weekday)) / 7;
                self.weekdays
                    .as_ref()
                    .is_some_and(|days| days.contains(&weekday))
                    && weeks % n == 0
            }
            Frequency::Monthly => {
                let months =
                    years * 12 + i64::from(date.month()) - i64::from(self.start_date.month());
                date.day() == self.month_day.unwrap_or(1) && months % n == 0
            }
            Frequency::Yearly => {
                date.month() == self.year_month.unwrap_or(1)
                    && date.day() == self.year_day.unwrap_or(1)
                    && years % n == 0
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn active(rule: Value, now: &str) -> Option<String> {
        let rule: Recurrence = serde_json::from_value(rule).unwrap();
        rule.active_occurrence(now.parse().unwrap())
            .unwrap()
            .map(|date| date.to_string())
    }

    #[test]
    fn schedule_uses_the_account_wall_clock_and_carries_only_real_occurrences() {
        let rule = json!({"freq":"daily", "startDate":"2025-01-01", "interval":2, "time":"09:00"});
        assert_eq!(
            active(rule.clone(), "2025-01-03T08:59:00").as_deref(),
            Some("2025-01-01")
        );
        assert_eq!(
            active(rule, "2025-01-03T09:00:00").as_deref(),
            Some("2025-01-03")
        );
        assert_eq!(
            active(
                json!({"freq":"daily", "startDate":"2025-01-03", "time":"09:00", "carryOver":false}),
                "2025-01-03T08:59:00"
            ),
            None
        );
    }

    #[test]
    fn weekly_intervals_anchor_to_sunday_and_monthly_dates_are_not_rolled() {
        let weekly =
            json!({"freq":"weekly", "startDate":"2025-01-04", "interval":2, "weekdays":[0,6]});
        assert_eq!(
            active(weekly, "2025-01-11T12:00:00").as_deref(),
            Some("2025-01-04")
        );
        let monthly = json!({"freq":"monthly", "startDate":"2025-01-01", "monthDay":31});
        assert_eq!(
            active(monthly, "2025-03-01T12:00:00").as_deref(),
            Some("2025-01-31")
        );
    }

    #[test]
    fn yearly_rules_respect_leap_days_and_inclusive_end_dates() {
        let rule = json!({"freq":"yearly", "startDate":"2020-01-01", "endDate":"2024-02-29", "yearMonth":2, "yearDay":29});
        assert_eq!(
            active(rule, "2028-03-01T12:00:00").as_deref(),
            Some("2024-02-29")
        );
        assert_eq!(
            active(
                json!({"freq":"yearly", "startDate":"2020-03-01", "endDate":"2023-02-28", "yearMonth":2, "yearDay":29}),
                "2028-03-01T12:00:00"
            ),
            None
        );
    }
}
