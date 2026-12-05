import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { nextCookies } from "better-auth/next-js";
import { prisma } from "./db";

// Connexion par numéro + PIN à 4 chiffres. Better Auth gère la session et le stockage du « mot de passe » ;
// ce mot de passe est une empreinte calculée par le serveur (voir src/server/pin.ts), jamais le PIN brut.
// La création de compte et l'activation passent par src/server/accounts.ts, pas par les routes publiques.
export const auth = betterAuth({
  database: prismaAdapter(prisma, { provider: "mysql" }),
  emailAndPassword: { enabled: true, disableSignUp: true },
  advanced: {
    database: { generateId: "uuid" }, // cohérent avec VARCHAR(36)
    // Chez Hostinger, X-Real-IP contient une seule adresse (X-Forwarded-For en contient 3).
    // /api/health (administrateur) permet de vérifier qu'il s'agit bien de l'adresse du visiteur.
    ipAddress: { ipAddressHeaders: ["x-real-ip"] },
  },
  session: { expiresIn: 60 * 60 * 24 * 30 },
  plugins: [nextCookies()], // doit rester en dernier : écrit le cookie de session depuis une server action
});
