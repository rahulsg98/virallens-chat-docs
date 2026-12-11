import { afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { like } from "drizzle-orm";
import { createApp } from "../src/app";
import { db, pool, schema } from "../src/db/client";

const app = createApp();
const run = `t${Date.now()}`;
const email = (name: string) => `${run}-${name}@test.local`;
const password = "correct horse battery";
const signupBody = (name: string) => ({ name: `User ${name}`, email: email(name), password, confirmPassword: password });

const sessionCookie = (res: request.Response) =>
  ([] as string[]).concat(res.headers["set-cookie"] ?? []).find((c) => c.startsWith("docchat_session="));

afterAll(async () => {
  await db.delete(schema.users).where(like(schema.users.email, `${run}-%`));
  await pool.end();
});

describe("auth", () => {
  it("signs up, sets an httpOnly session cookie, and never returns the password hash", async () => {
    const res = await request(app).post("/api/auth/signup").send(signupBody("a"));
    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe(email("a"));
    expect(res.body.user.name).toBe("User a");
    expect(JSON.stringify(res.body)).not.toContain("argon2");
    const cookie = sessionCookie(res);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  it("normalises email case and rejects duplicates", async () => {
    await request(app).post("/api/auth/signup").send(signupBody("dup")).expect(201);
    const res = await request(app)
      .post("/api/auth/signup")
      .send({ ...signupBody("dup"), email: email("dup").toUpperCase() });
    expect(res.status).toBe(409);
  });

  it("validates input", async () => {
    const res = await request(app).post("/api/auth/signup").send({ name: "", email: "not-an-email", password: "short", confirmPassword: "short" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
  });

  it("requires a name and matching password confirmation", async () => {
    const blankName = await request(app).post("/api/auth/signup").send({ ...signupBody("noname"), name: "   " });
    expect(blankName.status).toBe(400);
    expect(JSON.stringify(blankName.body)).toContain("Enter your name");
    const mismatch = await request(app).post("/api/auth/signup").send({ ...signupBody("mismatch"), confirmPassword: "something else!" });
    expect(mismatch.status).toBe(400);
    expect(JSON.stringify(mismatch.body)).toContain("Passwords don't match");
    // Neither attempt created an account.
    await request(app).post("/api/auth/signup").send(signupBody("mismatch")).expect(201);
  });

  it("logs in with correct credentials and gives the same error for a wrong password or unknown email", async () => {
    await request(app).post("/api/auth/signup").send(signupBody("login")).expect(201);

    const ok = await request(app).post("/api/auth/login").send(signupBody("login"));
    expect(ok.status).toBe(200);
    expect(sessionCookie(ok)).toBeDefined();

    const wrongPw = await request(app).post("/api/auth/login").send({ email: email("login"), password: "wrong password!" });
    const noUser = await request(app).post("/api/auth/login").send(signupBody("ghost"));
    expect(wrongPw.status).toBe(401);
    expect(noUser.status).toBe(401);
    expect(wrongPw.body).toEqual(noUser.body);
  });

  it("protects /me and accepts only valid sessions", async () => {
    await request(app).get("/api/auth/me").expect(401);
    await request(app).get("/api/auth/me").set("Cookie", "docchat_session=forged.token.value").expect(401);

    const signup = await request(app).post("/api/auth/signup").send(signupBody("me"));
    const me = await request(app).get("/api/auth/me").set("Cookie", sessionCookie(signup)!.split(";")[0]!);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email("me"));
  });

  it("rejects a valid token whose user was deleted", async () => {
    const signup = await request(app).post("/api/auth/signup").send(signupBody("gone"));
    await db.delete(schema.users).where(like(schema.users.email, email("gone")));
    await request(app).get("/api/auth/me").set("Cookie", sessionCookie(signup)!.split(";")[0]!).expect(401);
  });

  it("clears the cookie on logout", async () => {
    const res = await request(app).post("/api/auth/logout");
    expect(res.status).toBe(204);
    expect(sessionCookie(res)).toMatch(/Expires=Thu, 01 Jan 1970/);
  });
});
