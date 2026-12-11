import { z } from "zod";

export const credentialsSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email({ message: "Enter a valid email address" }))
    .refine((e) => e.length <= 254, "Email is too long"),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password must be at most 128 characters"),
});

export type Credentials = z.infer<typeof credentialsSchema>;

export const signupSchema = credentialsSchema
  .extend({
    name: z
      .string()
      .trim()
      .min(1, "Enter your name")
      .max(80, "Name must be at most 80 characters"),
    confirmPassword: z.string(),
  })
  .refine((v) => v.password === v.confirmPassword, {
    message: "Passwords don't match",
    path: ["confirmPassword"],
  });

export type SignupInput = z.infer<typeof signupSchema>;

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  createdAt: string;
}
