import { useState } from "react";
import type { FormEvent } from "react";
import "./Login.css";

interface LoginProps {
  onLogin: () => void;
}

export default function Login({ onLogin }: LoginProps) {
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (loading) return;

    setError("");
    setLoading(true);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        credentials: "same-origin",
        body: JSON.stringify({ password }),
      });

      if (response.status === 401) {
        setError("Incorrect password. Please try again.");
        return;
      }

      if (response.status === 429) {
        setError("Too many attempts. Please wait 5 minutes.");
        return;
      }

      if (!response.ok) {
        throw new Error("Login failed");
      }

      const sessionResponse = await fetch("/api/auth/status", {
        credentials: "same-origin",
        cache: "no-store",
      });

      if (!sessionResponse.ok) {
        throw new Error("Session verification failed");
      }

      const session = await sessionResponse.json();

      if (!session.authenticated) {
        setError("Session could not be established. Check browser cookies.");
        return;
      }

      setPassword("");
      onLogin();

    } catch {
      setError("Unable to connect or establish a session. Please try again.");

    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="login-page">

      <div className="login-brand">
        <div className="login-logo">
          <svg
            width="48"
            height="48"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        </div>

        <h1>PRISM Annotator</h1>
        <p>Retinal Lesion Annotation Studio</p>
      </div>

      <form className="login-card" onSubmit={handleLogin}>

        <h2>Welcome</h2>

        <p className="login-description">
          Enter the access password to begin annotating.
        </p>

        <label htmlFor="access-password">
          Access Password
        </label>

        <div className="password-field">
          <input
            id="access-password"
            type={showPassword ? "text" : "password"}
            placeholder="Enter password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            maxLength={256}
            required
            disabled={loading}
          />

          <button
            type="button"
            className="password-toggle"
            onClick={() => setShowPassword(!showPassword)}
          >
            {showPassword ? "Hide" : "Show"}
          </button>
        </div>

        {error && (
          <p className="login-error" role="alert">
            {error}
          </p>
        )}

        <button
          type="submit"
          className="login-submit"
          disabled={loading || !password}
        >
          {loading ? "Verifying..." : "Access Annotator"}
        </button>

      </form>

      <footer className="login-footer">
        PRISM Annotator | Retinal Image Research
      </footer>

    </main>
  );
}