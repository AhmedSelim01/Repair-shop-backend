// controllers/authController.js
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const asyncHandler = require('express-async-handler');
const normalizePhone = require ('../utils/normalizePhone');
const passwordResetLimiter = require('../models/RateLimiter');
require('dotenv').config();

const JWT_SECRET = process.env.JWT_SECRET;
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '1d';

if(typeof(JWT_SECRET) !== "string" || JWT_SECRET.trim().length < 32) {
  throw new Error("The JWT secret does not meet the requirements");
}

// --------------------
// Helper functions
// --------------------
const isStrongPassword = (pw) => {
  if (!pw || typeof pw !== 'string') return false;
  
  if(Buffer.byteLength(pw, 'utf8') > 72) return false;

  return /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&]).{8,}$/.test(pw);
};

const isValidEmail = (email) => {
  if (!email || typeof email !== 'string') return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
};

const generateToken = (user) =>
  jwt.sign(
    {
      id: user._id.toString()
    },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN }
  );

const findUserByEmailOrPhone = async ({ email, phone }) => {

  if(email !== undefined && typeof(email) !== "string") {
    const err = new Error ("Email must be a string");
    err.status = 400;
    throw err;
  }

  if(!email?.trim() && !phone?.trim()) {
    const err = new Error ("At least the email or the phone number must be provided");
    err.status = 400;
    throw err;
  }

  if(phone) {phone = normalizePhone(phone); }

  return User.findOne({
    $or: [
      email?.trim() ? { email: email.toLowerCase().trim() } : null,
      phone?.trim() ? { phone: phone } : null,
    ].filter(Boolean),
  });
};

// --------------------
// REGISTER USER
// --------------------
exports.registerUser = asyncHandler(async (req, res) => {
  const { name, email, phone, password } = req.body;

  // Validate mandatory field types before processing input
  if(typeof(name) !== "string" || typeof(email) !== "string" || typeof(password) !== "string") {
    const err = new Error ("Name, email, and Password need to be a string");
    err.status = 400;
    throw err;
  }

  // Phone is optional, but must be a string when provided
  if(phone !== undefined && typeof(phone) !== "string") {
    const err = new Error ("Phone number must be a string");
    err.status = 400;
    throw err;
  }
  
  // Reject provided empty or whitespace-only phone numbers
  if(phone !== undefined && phone.trim() === "") {
    const err = new Error ("Phone number must not be blank");
    err.status = 400;
    throw err;
  }

  // Reject empty required fields and whitespace-only names or emails
  if(!name.trim() || !email.trim() || !password) {
    return res.status(400).json({
      success: false,
      message: 'Name, email, and password are required.',
    });
  }

  // Validate email format
  if(!isValidEmail(email)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid email format.',
    });
  }

  // Enforce password strength requirements
  if(!isStrongPassword(password)) {
    return res.status(400).json({
      success: false,
      message:
        `Password requirements:
        - Minimum length: 8 characters.
        - Maximum length: 72 standard English letters, numbers or symbols (fewer when using Arabic letters or emojis).
        - At least one uppercase letter.
        - At least one lowercase letter.
        - At least one number.
        - At least one special character: @$!%\*?&.`
    });
  }

  // Check for existing accounts before creating a new user
  if(await findUserByEmailOrPhone({ email })) {
    return res.status(409).json({
      success: false,
      message: 'Email already in use.',
    });
  }

  // Check for existing accounts before creating a new user
  if(phone && (await findUserByEmailOrPhone({ phone }))) {
    return res.status(409).json({
      success: false,
      message: 'Phone already in use.',
    });
  }

  try {
    const userData = { name, email: email.toLowerCase().trim(), password }
    if(phone !== undefined){
      userData.phone = phone;
    }
    // Create user with the default role defined by the schema
    const user = await User.create(userData);
    res.status(201).json({
      success: true,
      _id: user._id,
      email: user.email,
      role: user.role,
      token: generateToken(user),
      message: 'User registered successfully.',
    });
  } catch (err) {
    if(err.code === 11000){
      return res.status(409).json({
      success: false,
      message: 'Email already in use.',
    });
    }
    throw err;
  }
});

// --------------------
// LOGIN USER
// --------------------
exports.loginUser = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  if(typeof(email) !== "string" || typeof(password) !== "string") {
    const err = new Error ("Email and Password need to be a string");
    err.status = 400;
    throw err;
  }

  if (!email.trim() || !password) {
    return res.status(400).json({
      success: false,
      message: 'Email and password are required.',
    });
  }

  if(Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(400).json({ 
      success: false, 
      message: "Password is too long. Please use a shorter password"
    })
  }

  const user = await findUserByEmailOrPhone({ email });

  if (!user || !(await user.matchPassword(password))) {
    return res.status(401).json({
      success: false,
      message: 'Invalid email or password.',
    });
  }

  if(user.isActive !== true || user.isDeleted !== false) {
      return res.status(403).json({
        success: false,
        message: "Access denied" 
    })
  }

  res.status(200).json({
    success: true,
    _id: user._id,
    name: user.name,
    email: user.email,
    role: user.role,
    token: generateToken(user),
  });
});

// --------------------
// REQUEST RESET CODE
// --------------------
exports.requestResetCode = asyncHandler(async (req, res) => {
  const { email, phone } = req.body;

  try {
    await passwordResetLimiter.consume(req.ip);
  } catch {
    return res.status(429).json({
      success: false,
      message: 'Too many requests. Try again later.',
    });
  }

  if (!email && !phone) {
    return res.status(400).json({
      success: false,
      message: 'Email or phone is required.',
    });
  }

  const user = await findUserByEmailOrPhone({ email, phone });

  // Do not reveal account existence
  if (!user) {
    return res.status(200).json({
      success: true,
      message: 'If the account exists, a reset code will be sent.',
    });
  }

  const resetCode = crypto.randomInt(100000, 999999).toString();

  user.resetCode = resetCode;
  user.resetCodeExpires = Date.now() + 5 * 60 * 1000; // 5 minutes
  await user.save();

  console.info(
    `Password reset code for ${user.email || user.phone}: ${resetCode}`
  );

  res.status(200).json({
    success: true,
    message: 'If the account exists, a reset code will be sent.',
  });
});

// --------------------
// RESET PASSWORD
// --------------------
exports.resetPassword = asyncHandler(async (req, res) => {
  const { email, phone, resetCode, newPassword } = req.body;

  try {
    await passwordResetLimiter.consume(req.ip);
  } catch {
    return res.status(429).json({
      success: false,
      message: 'Too many requests. Try again later.',
    });
  }

  if (!resetCode || !newPassword || (!email && !phone)) {
    return res.status(400).json({
      success: false,
      message: 'resetCode, newPassword, and email or phone are required.',
    });
  }

  if (!isStrongPassword(newPassword)) {
    return res.status(400).json({
      success: false,
      message:
        `Password requirements:
        - Minimum length: 8 characters.
        - Maximum length: 72 standard English letters, numbers or symbols (fewer when using Arabic letters or emojis).
        - At least one uppercase letter.
        - At least one lowercase letter.
        - At least one number.
        - At least one special character: @$!%\*?&.`
    });
  }

  const user = await findUserByEmailOrPhone({ email, phone });

  if (
    !user ||
    !user.resetCode ||
    user.resetCode !== String(resetCode) ||
    user.resetCodeExpires < Date.now()
  ) {
    return res.status(400).json({
      success: false,
      message: 'Invalid or expired reset code.',
    });
  }

  user.password = newPassword;
  user.resetCode = null;
  user.resetCodeExpires = null;
  await user.save();

  res.status(200).json({
    success: true,
    message: 'Password reset successfully.',
  });
});