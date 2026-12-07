// Staff roles of the hall. `route` = complaint routing key used by the AI triage.
const STAFF_TYPES = {
  provost:           { label: 'Provost',               emoji: '🎓', route: 'provost',        oversight: true,  reports: true,  notices: true,  students: true },
  assistant_provost: { label: 'Assistant Provost',     emoji: '🧑‍💼', route: 'provost',        oversight: true,  reports: true,  notices: true,  students: true },
  dining_manager:    { label: 'Dining Manager',        emoji: '🍽️', route: 'dining_manager', dining: true },
  accountant:        { label: 'Accountant / Office',   emoji: '💰', route: 'accountant',     dues: true, reports: true, students: true },
  electrician:       { label: 'Electrician',           emoji: '⚡', route: 'electrician' },
  maintenance:       { label: 'Maintenance / Plumber', emoji: '🔧', route: 'maintenance' },
  cleaner:           { label: 'Cleaner',               emoji: '🧹', route: 'cleaner' },
  security:          { label: 'Security Guard',        emoji: '🛡️', route: 'security' },
};
const STAFF_KEYS = Object.keys(STAFF_TYPES);
module.exports = { STAFF_TYPES, STAFF_KEYS };
