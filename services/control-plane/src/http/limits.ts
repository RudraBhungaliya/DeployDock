import { rateLimit } from 'express-rate-limit'

const message = { error: 'Too many requests. Wait a moment and try again.' }
const limiter = (windowMs: number, limit: number, keyGenerator?: (req: any, res: any) => string) =>
    rateLimit({ windowMs, limit, standardHeaders: 'draft-7', legacyHeaders: false, message, ...(keyGenerator ? { keyGenerator } : {}) })
const byUser = (_req: any, res: any) => res.locals.authUser.userId

// Counters live in memory because one API process runs per installation.
// Signed-in limits follow the user, so people behind one address are separate.
export const createLimits = () => ({
    // Behind Cloudflare many visitors share an address, so this stays generous.
    signIn: limiter(10 * 60000, 300),
    callbacks: limiter(60000, 30, req => req.originalUrl.split('?')[0].toLowerCase()),
    user: limiter(60000, 600, byUser),
    deploy: limiter(10 * 60000, 30, byUser),
})
