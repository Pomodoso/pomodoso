-- Each flag means this row was created by limited sync (or one of its
-- explicitly approved agent tools) and never subsequently touched by any
-- other writer. Existing rows start false; a limited write never adopts one.
-- This is server metadata only: it is not part of the sync wire or backups.
-- No retention job or deletion is enabled by this migration.

CREATE FUNCTION stamp_agent_mirror_user_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.agent_mirror := COALESCE(current_setting('pomodoso.agent_mirror_owner', true) = NEW.user_id::text, false);
    IF TG_OP = 'UPDATE' THEN
        NEW.agent_mirror := NEW.agent_mirror AND OLD.agent_mirror AND OLD.user_id = NEW.user_id;
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION stamp_agent_mirror_workspace() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.agent_mirror := COALESCE(current_setting('pomodoso.agent_mirror_owner', true) = NEW.owner_id::text, false);
    IF TG_OP = 'UPDATE' THEN
        NEW.agent_mirror := NEW.agent_mirror AND OLD.agent_mirror AND OLD.owner_id = NEW.owner_id;
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION stamp_agent_mirror_workspace_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    mirror_owner text := current_setting('pomodoso.agent_mirror_owner', true);
BEGIN
    NEW.agent_mirror := mirror_owner IS NOT NULL AND mirror_owner <> '' AND EXISTS (
        SELECT 1 FROM workspace WHERE id = NEW.workspace_id AND owner_id::text = mirror_owner
    );
    IF TG_OP = 'UPDATE' THEN
        -- A move can involve a workspace of uncertain origin. Never inherit
        -- provenance across a move, even between this user's own workspaces.
        NEW.agent_mirror := NEW.agent_mirror AND OLD.agent_mirror AND OLD.workspace_id = NEW.workspace_id;
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION stamp_agent_mirror_member() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.agent_mirror := COALESCE(current_setting('pomodoso.agent_mirror_owner', true) = NEW.user_id::text, false)
        AND EXISTS (SELECT 1 FROM workspace WHERE id = NEW.workspace_id AND owner_id = NEW.user_id);
    IF TG_OP = 'UPDATE' THEN
        NEW.agent_mirror := NEW.agent_mirror AND OLD.agent_mirror AND OLD.user_id = NEW.user_id
                             AND OLD.workspace_id = NEW.workspace_id;
    END IF;
    RETURN NEW;
END $$;

DO $$
DECLARE rel text;
BEGIN
    FOREACH rel IN ARRAY ARRAY['habit', 'habit_log', 'achievement', 'user_setting', 'detection_rule', 'device', 'plugin', 'plugin_record']
    LOOP
        EXECUTE format('ALTER TABLE %I ADD COLUMN agent_mirror boolean NOT NULL DEFAULT false', rel);
        EXECUTE format('CREATE TRIGGER stamp_agent_mirror BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION stamp_agent_mirror_user_row()', rel);
    END LOOP;
    FOREACH rel IN ARRAY ARRAY['task', 'task_order', 'project', 'pomodoro_session', 'meeting']
    LOOP
        EXECUTE format('ALTER TABLE %I ADD COLUMN agent_mirror boolean NOT NULL DEFAULT false', rel);
        EXECUTE format('CREATE TRIGGER stamp_agent_mirror BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION stamp_agent_mirror_workspace_row()', rel);
    END LOOP;
END $$;

ALTER TABLE workspace ADD COLUMN agent_mirror boolean NOT NULL DEFAULT false;
CREATE TRIGGER stamp_agent_mirror BEFORE INSERT OR UPDATE ON workspace
    FOR EACH ROW EXECUTE FUNCTION stamp_agent_mirror_workspace();
ALTER TABLE workspace_member ADD COLUMN agent_mirror boolean NOT NULL DEFAULT false;
CREATE TRIGGER stamp_agent_mirror BEFORE INSERT OR UPDATE ON workspace_member
    FOR EACH ROW EXECUTE FUNCTION stamp_agent_mirror_member();

-- Restricted to enumerated mirror content. Do not include agents, grants,
-- subscriptions, directory listings, or any other account metadata.
CREATE VIEW agent_mirror_rows AS
    SELECT owner_id AS user_id, agent_mirror FROM workspace
    UNION ALL SELECT w.owner_id, m.agent_mirror FROM workspace_member m JOIN workspace w ON w.id = m.workspace_id
    UNION ALL SELECT w.owner_id, t.agent_mirror FROM task t JOIN workspace w ON w.id = t.workspace_id
    UNION ALL SELECT w.owner_id, o.agent_mirror FROM task_order o JOIN workspace w ON w.id = o.workspace_id
    UNION ALL SELECT w.owner_id, p.agent_mirror FROM project p JOIN workspace w ON w.id = p.workspace_id
    UNION ALL SELECT w.owner_id, s.agent_mirror FROM pomodoro_session s JOIN workspace w ON w.id = s.workspace_id
    UNION ALL SELECT w.owner_id, m.agent_mirror FROM meeting m JOIN workspace w ON w.id = m.workspace_id
    UNION ALL SELECT user_id, agent_mirror FROM habit
    UNION ALL SELECT user_id, agent_mirror FROM habit_log
    UNION ALL SELECT user_id, agent_mirror FROM achievement
    UNION ALL SELECT user_id, agent_mirror FROM user_setting
    UNION ALL SELECT user_id, agent_mirror FROM detection_rule
    UNION ALL SELECT user_id, agent_mirror FROM device
    UNION ALL SELECT user_id, agent_mirror FROM plugin
    UNION ALL SELECT user_id, agent_mirror FROM plugin_record;
