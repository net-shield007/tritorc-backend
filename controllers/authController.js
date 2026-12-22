const knexConfig = require('../knexfile').development;
const knex = require('knex')(knexConfig);
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');


const { getJwtSecret } = require('../utils/jwtSecret');

exports.register = async (req, res, next) => {
  const { name, email, password, role } = req.body;
  try {
    const hashedPassword = await bcrypt.hash(password, 10);
    const [id] = await knex('users')
      .insert({ 
        name, 
        email, 
        password: hashedPassword,
        role: role || 'viewer'
      })
      .returning('id');
    res.status(201).json({ "message": "User Registered Successfully" });
  } catch (err) {
    next(err);
  }
};

exports.login = async (req, res, next) => {
  const { email, password } = req.body;
  try {
    const user = await knex('users').where({ email }).first();
    if (!user) return res.status(400).json({ error: 'Invalid credentials' });

    const match = await bcrypt.compare(password, user.password);
    if (!match) return res.status(400).json({ error: 'Invalid credentials' });

    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role },
      getJwtSecret(),
      { expiresIn: '1h' }
    );
    res.json({ token });
  } catch (err) {
    next(err);
  }
};

// Everyone who can log in to the leads dashboard (never returns the password hash).
exports.listUsers = async (req, res, next) => {
  try {
    const users = await knex('users').select('id', 'name', 'email', 'role').orderBy('id');
    res.json({ data: users });
  } catch (err) {
    next(err);
  }
};

// Set a new password for a user. Admins cannot touch super admins.
exports.setUserPassword = async (req, res, next) => {
  const { password } = req.body || {};
  try {
    if (typeof password !== 'string' || password.length < 8) {
      return res.status(400).json({ message: 'Password must be at least 8 characters' });
    }
    const user = await knex('users').where({ id: req.params.id }).first();
    if (!user) return res.status(404).json({ message: 'User not found' });
    if (user.role === 'superadmin' && req.user.role !== 'superadmin') {
      return res.status(403).json({ message: 'Only a super admin can change a super admin password' });
    }
    await knex('users').where({ id: user.id }).update({ password: await bcrypt.hash(password, 10) });
    res.json({ message: 'Password updated' });
  } catch (err) {
    next(err);
  }
};
