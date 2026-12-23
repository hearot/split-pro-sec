-- pg_cron restricts access to cron.timezone. On a restricted connection the administrator
-- mirrors this single setting with ALTER DATABASE ... SET splitpro.cron_timezone.
CREATE FUNCTION public.splitpro_cron_timezone()
RETURNS TEXT LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
    calendar_zone TEXT;
BEGIN
    SELECT setting INTO calendar_zone FROM pg_catalog.pg_settings WHERE name = 'cron.timezone';
    IF calendar_zone IS NULL THEN
        calendar_zone := pg_catalog.current_setting('splitpro.cron_timezone', true);
    END IF;
    IF calendar_zone IS NULL OR btrim(calendar_zone) = '' THEN
        RAISE EXCEPTION 'Set splitpro.cron_timezone on the database to the pg_cron time zone';
    END IF;
    -- Reject an invalid setting before returning it to a caller or scheduling any new expenses.
    PERFORM pg_catalog.timezone(calendar_zone, CURRENT_TIMESTAMP);
    RETURN calendar_zone;
END;
$$;

-- Replacing the existing function keeps already scheduled jobs and their IDs intact.
CREATE OR REPLACE FUNCTION public.duplicate_expense_with_participants(original_expense_id UUID)
RETURNS UUID AS $$
DECLARE
    new_expense_id UUID;
    recurrence_id INTEGER;
    calendar_zone TEXT := public.splitpro_cron_timezone();
    occurrence_day DATE := (CURRENT_TIMESTAMP AT TIME ZONE calendar_zone)::date;
    initial_day DATE;
    last_day DATE;
BEGIN
    SELECT "recurrenceId" INTO recurrence_id FROM "Expense" WHERE id = original_expense_id;
    IF recurrence_id IS NULL THEN RETURN NULL; END IF;
    SELECT "lastOccurrenceDate" INTO last_day FROM "ExpenseRecurrence"
    WHERE id = recurrence_id FOR UPDATE;
    SELECT (("expenseDate" AT TIME ZONE 'UTC') AT TIME ZONE calendar_zone)::date
    INTO initial_day FROM "Expense" WHERE id = original_expense_id;
    IF occurrence_day <= initial_day OR occurrence_day <= last_day THEN
        RETURN NULL;
    END IF;
    UPDATE "ExpenseRecurrence" SET "lastOccurrenceDate" = occurrence_day WHERE id = recurrence_id;
    -- STEP 1: Insert the new expense and get its new ID
    INSERT INTO "Expense" (
        "paidBy", "addedBy", name, category, amount, "splitType", "expenseDate", "updatedAt",
        currency, "groupId", "updatedBy", "recurrenceId"
    )
    SELECT
        "paidBy", "addedBy", name, category, amount, "splitType", CURRENT_TIMESTAMP AT TIME ZONE 'UTC', CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
        currency, "groupId", "updatedBy", "recurrenceId"
    FROM "Expense"
    WHERE id = original_expense_id
    RETURNING id INTO new_expense_id;
    -- STEP 2: Insert the new expense participants
    INSERT INTO "ExpenseParticipant" (
        "expenseId", "userId", amount
    )
    SELECT
        new_expense_id, "userId", amount
    FROM "ExpenseParticipant"
    WHERE "expenseId" = original_expense_id;
    -- STEP 3: Set notified to false in the ExpenseRecurrence table
    UPDATE "ExpenseRecurrence"
    SET notified = false
    WHERE id = (SELECT "recurrenceId" FROM "Expense" WHERE id = original_expense_id);
    -- STEP 4: Return the new expense ID
    RETURN new_expense_id;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp;
