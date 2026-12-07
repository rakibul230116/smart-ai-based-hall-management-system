-- Run this ONE TIME in MySQL to add AI fields to complaints table
-- Command: mysql -u root -p hall_management < migrations/ai_fields.sql

ALTER TABLE complaints
  ADD COLUMN IF NOT EXISTS severity    VARCHAR(10)  DEFAULT 'medium' AFTER category,
  ADD COLUMN IF NOT EXISTS location    VARCHAR(255) DEFAULT ''       AFTER severity,
  ADD COLUMN IF NOT EXISTS ai_response TEXT                          AFTER location,
  ADD COLUMN IF NOT EXISTS notify_role VARCHAR(50)  DEFAULT 'admin'  AFTER ai_response;

SELECT 'Migration done! AI fields added to complaints table.' AS result;
