import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { Errors } from '../utils/errors.js';

export function signToken(user) {
  const id = typeof user._id === 'object' ? user._id.toString() : user.id;
  return jwt.sign(
    {
      sub: id,
      role: user.role,
    },
    env.JWT_SECRET,
    { expiresIn: env.JWT_EXPIRES_IN }
  );
}

export function verifyToken(token) {
  return jwt.verify(token, env.JWT_SECRET);
}

export function authenticate(req, _res, next) {
  const authHeader = req.headers.authorization;
  let token = null;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else if (typeof req.query?.token === 'string' && req.query.token.trim()) {
    // Allow ?token= for browser EventSource SSE connections
    token = req.query.token.trim();
  }

  if (!token) {
    return next(Errors.unauthorized('Missing or invalid Authorization header'));
  }

  try {
    const payload = verifyToken(token);
    req.user = {
      id: payload.sub,
      role: payload.role,
    };
    return next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return next(Errors.unauthorized('Token expired', 'TOKEN_EXPIRED'));
    }
    return next(Errors.unauthorized('Invalid token', 'INVALID_TOKEN'));
  }
}

export function requireRole(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.user) {
      return next(Errors.unauthorized());
    }
    if (!allowedRoles.includes(req.user.role)) {
      return next(
        Errors.forbidden(
          `Role '${req.user.role}' is not allowed. Required: ${allowedRoles.join(', ')}`
        )
      );
    }
    return next();
  };
}
