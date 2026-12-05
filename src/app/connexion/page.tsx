"use client";
import { useState } from "react";
import { ActionForm } from "@/components/action-form";
import { loginAction, claimAction, registerAction } from "./actions";

type Mode = "login" | "claim" | "register";

// Champs contrôlés : après une erreur, React 19 vide les champs non contrôlés d'un formulaire ; on garde le numéro et le nom saisis.
const Phone = ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
  <label className="field"><span>Numéro de téléphone</span>
    <input name="phone" type="tel" inputMode="tel" autoComplete="tel" value={value} onChange={(e) => onChange(e.target.value)} required />
  </label>
);
const Pin = ({ name, label, auto }: { name: string; label: string; auto: "current-password" | "new-password" }) => (
  <label className="field"><span>{label}</span>
    <input name={name} type="password" inputMode="numeric" pattern="[0-9]{4}" minLength={4} maxLength={4} autoComplete={auto} required />
  </label>
);

export default function Connexion() {
  const [mode, setMode] = useState<Mode>("login");
  const [phone, setPhone] = useState("+241 ");
  const [name, setName] = useState("");
  return (
    <main className="page" style={{ paddingTop: "14vh" }}>
      <h1>Tontine</h1>
      <p className="muted" style={{ marginTop: "0.4rem", marginBottom: "2rem" }}>
        {mode === "login" && "Connectez-vous avec votre numéro et votre PIN à 4 chiffres."}
        {mode === "claim" && "Première connexion, ou PIN oublié : utilisez le code d'accès remis par le responsable de votre tontine."}
        {mode === "register" && "Créez votre compte pour organiser une tontine."}
      </p>

      {mode === "login" && (
        <ActionForm action={loginAction} submit="Se connecter">
          <Phone value={phone} onChange={setPhone} />
          <Pin name="pin" label="PIN (4 chiffres)" auto="current-password" />
        </ActionForm>
      )}
      {mode === "claim" && (
        <ActionForm action={claimAction} submit="Activer mon compte">
          <Phone value={phone} onChange={setPhone} />
          <label className="field"><span>Code d’accès (8 caractères)</span>
            <input name="code" autoCapitalize="characters" autoComplete="off" required minLength={8} maxLength={64} placeholder="ABCD-EFGH" />
          </label>
          <Pin name="pin" label="Choisissez votre PIN (4 chiffres)" auto="new-password" />
          <Pin name="pinConfirm" label="Confirmez votre PIN" auto="new-password" />
        </ActionForm>
      )}
      {mode === "register" && (
        <ActionForm action={registerAction} submit="Créer mon compte">
          <label className="field"><span>Nom complet</span><input name="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={100} /></label>
          <Phone value={phone} onChange={setPhone} />
          <Pin name="pin" label="Choisissez votre PIN (4 chiffres)" auto="new-password" />
          <Pin name="pinConfirm" label="Confirmez votre PIN" auto="new-password" />
        </ActionForm>
      )}

      <div style={{ display: "grid", gap: "0.5rem", marginTop: "1.5rem" }}>
        {mode !== "login" && <button type="button" className="btn btn-quiet" onClick={() => setMode("login")}>J’ai déjà un PIN</button>}
        {mode !== "claim" && <button type="button" className="btn btn-quiet" onClick={() => setMode("claim")}>J’ai un code d’accès</button>}
        {mode !== "register" && <button type="button" className="btn btn-quiet" onClick={() => setMode("register")}>Créer un compte (organisateur)</button>}
      </div>
    </main>
  );
}
