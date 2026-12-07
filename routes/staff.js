const express = require('express');
const router = express.Router();
const asyncHandler = require('../middleware/asyncHandler');
const { isStaff, requireStaffType } = require('../middleware/auth');
const raw = require('../controllers/staffController');
const c = Object.fromEntries(Object.entries(raw).map(([k, fn]) => [k, asyncHandler(fn)]));

router.use(isStaff);
router.get('/dashboard', c.dashboard);

// every staff type: own tasks + password
router.get('/tasks', c.tasks);
router.post('/tasks/:id/update', c.updateComplaint);
router.get('/password', c.passwordPage);
router.post('/password', c.changePassword);

// Provost / Assistant Provost
const oversight = requireStaffType('provost', 'assistant_provost');
router.get('/complaints', oversight, c.allComplaints);
router.get('/notices', oversight, c.notices);
router.post('/notices/add', oversight, c.addNotice);

// Provost, Assistant Provost, Accountant
router.get('/students', requireStaffType('provost', 'assistant_provost', 'accountant'), c.students);
router.get('/reports', requireStaffType('provost', 'assistant_provost', 'accountant'), c.reports);

// Dining manager
const dining = requireStaffType('dining_manager');
router.get('/menus', dining, c.menus);
router.post('/menus/add', dining, c.addMenu);
router.post('/menus/:id/delete', dining, c.deleteMenu);
router.get('/tokens', dining, c.tokens);
router.post('/tokens/use', dining, c.useToken);

// Accountant
const acct = requireStaffType('accountant');
router.get('/dues', acct, c.dues);
router.post('/dues/:id/pay', acct, c.payDue);

module.exports = router;
