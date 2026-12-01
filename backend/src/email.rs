//! Transactional email via Postmark. Best-effort: a failure never breaks the
//! request that triggered it — errors are logged and swallowed.

use serde_json::json;

use crate::AppState;

const APP_URL: &str = "https://pomodoso.com";
// Brand mark for the email header. Must be an absolute, hosted URL (Gmail strips
// data URIs / SVG).
//
// Lives in `web/public/`, because `web/` is what serves this apex domain — the
// file was originally only in `marketing/public/`, which is deployed elsewhere,
// so the URL fell through to the SPA's index.html. That returns 200 with
// `text/html`, which every mail client renders as a broken image rather than a
// missing one, so nothing about it looked like a 404. If this ever breaks
// again, check the content type, not the status code.
const LOGO_URL: &str = "https://pomodoso.com/email-logo.png";

/// Fire-and-forget: spawns the send so the caller (a webhook / `/me`) returns
/// immediately and email latency never blocks the user.
pub fn send_in_background(state: &AppState, to: String, subject: String, html: String) {
    let token = match &state.config.postmark_server_token {
        Some(k) => k.clone(),
        None => return, // emails disabled (no token) — already warned at boot
    };
    // Must be a verified Sender Signature or a domain with DKIM set up in
    // Postmark, otherwise every send comes back 422. No fallback sender here on
    // purpose: the old one silently sent Pomodoso mail from another product's
    // domain for months, which is worse than not sending at all.
    let from = match &state.config.postmark_from_email {
        Some(f) => f.clone(),
        None => {
            tracing::warn!("POSTMARK_FROM_EMAIL not set — skipping email to {to}");
            return;
        }
    };
    let http = state.http.clone();

    tokio::spawn(async move {
        let res = http
            .post("https://api.postmarkapp.com/email")
            .header("X-Postmark-Server-Token", token)
            .header("Accept", "application/json")
            .json(&json!({
                "From": from,
                "To": to,
                "Subject": subject,
                "HtmlBody": html,
                // Postmark rejects sends that don't name a stream once a server
                // has more than one. "outbound" is the default transactional
                // stream; broadcast streams are for marketing mail and would be
                // the wrong place for these.
                "MessageStream": "outbound",
            }))
            .send()
            .await;
        match res {
            Ok(r) if r.status().is_success() => {}
            Ok(r) => {
                let status = r.status();
                let body = r.text().await.unwrap_or_default();
                tracing::warn!("postmark: send failed ({status}): {body}");
            }
            Err(e) => tracing::warn!("postmark: request error: {e}"),
        }
    });
}

pub fn send_welcome(state: &AppState, to: &str, name: &str) {
    let first = first_name(name, to);
    send_in_background(
        state,
        to.to_owned(),
        "Welcome to Pomodoso 🍅".to_owned(),
        welcome_html(&first),
    );
}

pub fn send_payment_confirmation(state: &AppState, to: &str, name: &str, plan: &str) {
    let first = first_name(name, to);
    let (plan_label, blurb) = match plan {
        "founder_lifetime" => (
            "Founder Lifetime",
            "You have lifetime access to every Pomodoso feature — no recurring fees, ever. Thank you for being an early supporter.",
        ),
        _ => (
            "Pro",
            "Your Pro plan is active: multi-device sync, the web dashboard, unlimited workspaces and full history are all unlocked.",
        ),
    };
    send_in_background(
        state,
        to.to_owned(),
        "Your Pomodoso subscription is active 🎉".to_owned(),
        payment_html(&first, plan_label, blurb),
    );
}

fn first_name(name: &str, email: &str) -> String {
    let n = name.trim();
    if !n.is_empty() && !n.contains('@') {
        return n.split_whitespace().next().unwrap_or(n).to_owned();
    }
    email.split('@').next().unwrap_or("there").to_owned()
}

// ─── Templates ─────────────────────────────────────────────────────────────────
// Inline styles + table layout: the only thing that renders consistently across
// Gmail / Outlook / Apple Mail.
//
// Every email Pomodoso sends shares this base, including the ones Supabase Auth
// sends (confirm sign-up, sign-in link, password reset…): those are generated
// from it into `backend/emails/supabase/` and uploaded to the project (see
// `supabase_templates` and backend/scripts/push-supabase-email-templates.sh).

const TEXT: &str = "#1A1A17";
const BODY: &str = "#5F5D55";
const MUTED: &str = "#98948A";
const ACCENT: &str = "#C8553D";

/// Why the recipient is getting the email, in the footer.
#[derive(Clone, Copy)]
enum Footer {
    /// They have an account: welcome, billing.
    Account,
    /// Someone asked for it with this address, maybe not them: auth emails.
    #[allow(dead_code)] // see supabase_templates
    Requested,
}

fn shell(body: &str, footer: Footer) -> String {
    let reason = match footer {
        Footer::Account => "You're receiving this because you have a Pomodoso account.",
        Footer::Requested => {
            "You're receiving this because this address was used at Pomodoso. If it wasn't you, you can safely ignore it."
        }
    };
    format!(
        r#"<!doctype html><html><body style="margin:0;padding:0;background:#FBFAF7;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FBFAF7;padding:32px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <tr><td align="center">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#FFFFFF;border:1px solid #E8E5DD;border-radius:14px;overflow:hidden;">
      <tr><td style="padding:28px 32px 0;">
        <div style="display:inline-flex;align-items:center;gap:8px;">
          <img src="{LOGO_URL}" width="26" height="26" alt="Pomodoso" style="display:block;border:0;outline:none;text-decoration:none;" />
          <span style="font-size:16px;font-weight:700;color:{TEXT};">Pomodoso</span>
        </div>
      </td></tr>
      <tr><td style="padding:20px 32px 8px;">
{body}
      </td></tr>
      <tr><td style="padding:24px 32px 28px;border-top:1px solid #F0EDE6;">
        <p style="margin:0;font-size:11px;line-height:1.6;color:{MUTED};">
          {reason}<br>
          Pomodoso · <a href="https://pomodoso.com" style="color:{MUTED};">pomodoso.com</a> · <a href="mailto:support@pomodoso.com" style="color:{MUTED};">support@pomodoso.com</a>
        </p>
      </td></tr>
    </table>
  </td></tr>
</table>
</body></html>"#
    )
}

fn heading(text: &str) -> String {
    format!(
        r#"        <h1 style="margin:0 0 12px;font-size:21px;font-weight:700;color:{TEXT};letter-spacing:-0.3px;">{text}</h1>"#
    )
}

fn paragraph(text: &str) -> String {
    format!(
        r#"        <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:{BODY};">{text}</p>"#
    )
}

fn muted(text: &str) -> String {
    format!(
        r#"        <p style="margin:0 0 14px;font-size:12.5px;line-height:1.6;color:{MUTED};">{text}</p>"#
    )
}

fn button(href: &str, label: &str) -> String {
    format!(
        r#"        <p style="margin:6px 0 18px;"><a href="{href}" style="display:inline-block;background:{ACCENT};color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:600;padding:11px 22px;border-radius:9px;">{label}</a></p>"#
    )
}

// Only the generator test uses this: the server never sends auth emails,
// Supabase does, from the files that test writes.
#[allow(dead_code)]
/// A one-time code, big and easy to copy: the extension signs in with one.
fn code_box(code: &str) -> String {
    format!(
        r#"        <p style="margin:6px 0 18px;"><span style="display:inline-block;font-family:'SF Mono',Menlo,Consolas,monospace;font-size:26px;font-weight:700;letter-spacing:6px;color:{TEXT};background:#FBFAF7;border:1px solid #E8E5DD;border-radius:10px;padding:10px 18px;">{code}</span></p>"#
    )
}

// Only the generator test uses this: the server never sends auth emails,
// Supabase does, from the files that test writes.
#[allow(dead_code)]
/// The link spelled out, for when the button doesn't work.
fn fallback_link(href: &str) -> String {
    format!(
        r#"        <p style="margin:0 0 14px;font-size:11.5px;line-height:1.6;color:{MUTED};">Button not working? Paste this link into your browser:<br><a href="{href}" style="color:{MUTED};word-break:break-all;">{href}</a></p>"#
    )
}

fn welcome_html(first: &str) -> String {
    let body = [
        heading(&format!("Welcome, {first} 👋")),
        paragraph("Pomodoso brings your day into one place — your tasks and top priorities, a pomodoro timer that logs real time per task, your daily habits, and your calendar."),
        paragraph("A few good first steps: pin your top 3 priorities for today, start a pomodoro on a task, and add the habits you want to keep. Connect Google Calendar to see your meetings right alongside your work."),
        button(APP_URL, "Open the dashboard"),
    ]
    .join("\n");
    shell(&body, Footer::Account)
}

fn payment_html(first: &str, plan_label: &str, blurb: &str) -> String {
    let body = [
        heading(&format!("You're on {plan_label} 🎉")),
        paragraph(&format!("Thanks for upgrading, {first}. {blurb}")),
        muted(
            "Need an invoice or want to manage your plan? Open Billing from the dashboard sidebar.",
        ),
        button(&format!("{APP_URL}/settings/billing"), "Manage your plan"),
    ]
    .join("\n");
    shell(&body, Footer::Account)
}

// ─── Supabase Auth templates ────────────────────────────────────────────────────
//
// Supabase sends the auth emails itself, from templates set on the project.
// They're generated here so they share the base above. `{{ .X }}` are
// Supabase's (Go template) variables, left for it to fill in.

// Only the generator test uses this: the server never sends auth emails,
// Supabase does, from the files that test writes.
#[allow(dead_code)]
/// One of Supabase's auth email templates.
pub struct AuthTemplate {
    /// Supabase's name for it: `mailer_templates_<key>_content`.
    pub key: &'static str,
    pub subject: &'static str,
    pub html: String,
}

// Supabase's variables, left in for it to fill. Only the generator test
// uses these: the server never sends auth emails, Supabase does.
#[allow(dead_code)]
const URL: &str = "{{ .ConfirmationURL }}";
#[allow(dead_code)]
const CODE: &str = "{{ .Token }}";

// Only the generator test uses this: the server never sends auth emails,
// Supabase does, from the files that test writes.
#[allow(dead_code)]
pub fn supabase_templates() -> Vec<AuthTemplate> {
    vec![
        AuthTemplate {
            // Sign-up. Also what a new address gets when it signs in with a
            // code or link for the first time, so it carries the code too.
            key: "confirmation",
            subject: "Confirm your email for Pomodoso",
            html: shell(
                &[
                    heading("Confirm your email"),
                    paragraph("Thanks for signing up for Pomodoso. Confirm this address to finish creating your account."),
                    button(URL, "Confirm my email"),
                    muted("Signing in from the Pomodoso extension? Enter this code instead:"),
                    code_box(CODE),
                    fallback_link(URL),
                ]
                .join("\n"),
                Footer::Requested,
            ),
        },
        AuthTemplate {
            // The web and the phone sign in with the link; the extension with
            // the code (a link can't hand the session back to its popup). One
            // template serves both, so it has both.
            key: "magic_link",
            subject: "Your Pomodoso sign-in link",
            html: shell(
                &[
                    heading("Sign in to Pomodoso"),
                    paragraph("Use the button to sign in. The link works once and expires soon."),
                    button(URL, "Sign in"),
                    muted("Signing in from the Pomodoso extension? Enter this code:"),
                    code_box(CODE),
                    fallback_link(URL),
                ]
                .join("\n"),
                Footer::Requested,
            ),
        },
        AuthTemplate {
            key: "recovery",
            subject: "Reset your Pomodoso password",
            html: shell(
                &[
                    heading("Reset your password"),
                    paragraph("Someone asked to reset the password for this Pomodoso account. If it was you, choose a new one:"),
                    button(URL, "Choose a new password"),
                    muted("If you didn't ask for this, ignore this email: your password stays as it is."),
                    fallback_link(URL),
                ]
                .join("\n"),
                Footer::Requested,
            ),
        },
        AuthTemplate {
            key: "email_change",
            subject: "Confirm your new email for Pomodoso",
            html: shell(
                &[
                    heading("Confirm your new email"),
                    paragraph("Confirm that you want to change your Pomodoso email from <strong>{{ .Email }}</strong> to <strong>{{ .NewEmail }}</strong>."),
                    button(URL, "Confirm the change"),
                    muted("If you didn't ask for this, ignore this email and nothing changes."),
                    fallback_link(URL),
                ]
                .join("\n"),
                Footer::Requested,
            ),
        },
        AuthTemplate {
            key: "invite",
            subject: "You're invited to Pomodoso",
            html: shell(
                &[
                    heading("You're invited to Pomodoso"),
                    paragraph("You've been invited to Pomodoso: your tasks, a pomodoro timer that logs real time, your habits and your calendar, in one place."),
                    button(URL, "Accept the invite"),
                    fallback_link(URL),
                ]
                .join("\n"),
                Footer::Requested,
            ),
        },
        AuthTemplate {
            key: "reauthentication",
            subject: "Your Pomodoso confirmation code",
            html: shell(
                &[
                    heading("Confirm it's you"),
                    paragraph("Enter this code in Pomodoso to continue:"),
                    code_box(CODE),
                    muted("If you didn't ask for this, ignore this email."),
                ]
                .join("\n"),
                Footer::Requested,
            ),
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("emails/supabase")
    }

    /// The files uploaded to Supabase are generated from the templates above.
    /// Regenerate with `UPDATE_EMAILS=1 cargo test email`; this fails when
    /// they're stale, so the base can't drift from what Supabase sends.
    #[test]
    fn supabase_templates_are_current() {
        let update = std::env::var("UPDATE_EMAILS").is_ok();
        let mut subjects = serde_json::Map::new();
        for t in supabase_templates() {
            subjects.insert(t.key.to_owned(), serde_json::Value::from(t.subject));
            let path = dir().join(format!("{}.html", t.key));
            if update {
                std::fs::create_dir_all(dir()).unwrap();
                std::fs::write(&path, &t.html).unwrap();
            } else {
                let on_disk = std::fs::read_to_string(&path).unwrap_or_default();
                assert_eq!(
                    on_disk,
                    t.html,
                    "{} is stale: run UPDATE_EMAILS=1 cargo test email",
                    path.display()
                );
            }
        }
        let subjects =
            serde_json::to_string_pretty(&serde_json::Value::Object(subjects)).unwrap() + "\n";
        let path = dir().join("subjects.json");
        if update {
            std::fs::write(&path, &subjects).unwrap();
        } else {
            assert_eq!(
                std::fs::read_to_string(&path).unwrap_or_default(),
                subjects,
                "subjects.json is stale"
            );
        }
    }

    #[test]
    fn auth_templates_keep_supabase_variables() {
        for t in supabase_templates() {
            let needs = if t.key == "reauthentication" {
                "{{ .Token }}"
            } else {
                "{{ .ConfirmationURL }}"
            };
            assert!(t.html.contains(needs), "{} lost {needs}", t.key);
        }
        // The extension signs in with the code, so both templates it can get carry it.
        for key in ["confirmation", "magic_link"] {
            let t = supabase_templates()
                .into_iter()
                .find(|t| t.key == key)
                .unwrap();
            assert!(t.html.contains("{{ .Token }}"), "{key} needs the code");
        }
    }

    #[test]
    fn every_email_shares_the_base() {
        let all: Vec<String> = supabase_templates()
            .into_iter()
            .map(|t| t.html)
            .chain([welcome_html("Ana"), payment_html("Ana", "Pro", "x")])
            .collect();
        for html in all {
            assert!(html.contains(LOGO_URL));
            assert!(html.contains("support@pomodoso.com"));
        }
    }
}
