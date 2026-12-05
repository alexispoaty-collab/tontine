import "server-only";
import { headers } from "next/headers";
import { APIError } from "better-auth/api";
import { auth } from "@/lib/auth";
import type { CredentialPort, SignIn } from "./accounts";

// Écrit (ou remplace) l'empreinte du PIN dans le compte « credential » de Better Auth.
export const credentialPort: CredentialPort = {
  async setPassword(userId, derivedPassword) {
    const ctx = await auth.$context;
    const hash = await ctx.password.hash(derivedPassword);
    const accounts = await ctx.internalAdapter.findAccounts(userId);
    if (accounts.some((a) => a.providerId === "credential")) await ctx.internalAdapter.updatePassword(userId, hash);
    else await ctx.internalAdapter.linkAccount({ userId, providerId: "credential", accountId: userId, password: hash });
  },
};

// Ouvre la session (cookie posé par le plugin nextCookies). false = identifiants refusés ; toute autre erreur remonte.
export const signIn: SignIn = async (email, derivedPassword) => {
  try {
    await auth.api.signInEmail({ body: { email, password: derivedPassword }, headers: await headers() });
    return true;
  } catch (e) {
    if (e instanceof APIError) return false;
    throw e;
  }
};
