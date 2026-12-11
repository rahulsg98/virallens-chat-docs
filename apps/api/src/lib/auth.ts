import { hash, verify } from "@node-rs/argon2";
import { SignJWT, jwtVerify } from "jose";
import type { CookieOptions } from "express";
import { config, secureCookies } from "../config";

export const SESSION_COOKIE = "docchat_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
const secret = new TextEncoder().encode(config.JWT_SECRET);

export const hashPassword = (password: string) => hash(password);
export const verifyPassword = (passwordHash: string, password: string) => verify(passwordHash, password);

// A real hash of a throwaway password, used to keep login timing equal for unknown emails.
let dummyHash: Promise<string> | undefined;
export const getDummyHash = () => (dummyHash ??= hash("timing-equaliser-password"));

export async function signSession(userId: string): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
    .sign(secret);
}

export async function verifySession(token: string): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, secret, { algorithms: ["HS256"] });
    return typeof payload.sub === "string" ? payload.sub : null;
  } catch {
    return null;
  }
}

export const sessionCookieOptions: CookieOptions = {
  httpOnly: true,
  secure: secureCookies,
  sameSite: "lax",
  path: "/",
  maxAge: SESSION_TTL_SECONDS * 1000,
};
