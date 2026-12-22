const express = require('express');
const router = express.Router();
const { register, login, listUsers, setUserPassword } = require('../controllers/authController');
const auth = require('../middleware/auth');
const authorize = require('../middleware/authorize');

router.post('/register', auth, authorize(['superadmin', 'admin']), register);
router.post('/login', login);
router.get('/users', auth, authorize(['superadmin', 'admin']), listUsers);
router.put('/users/:id/password', auth, authorize(['superadmin', 'admin']), setUserPassword);

module.exports = router;
