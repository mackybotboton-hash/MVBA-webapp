"use client";

import * as React from "react";
import { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { Logo } from "@/components/shared/logo";
import { createClient } from "@/lib/supabase/client";
import { Eye, EyeOff, Loader2, X, Lock, Mail, User, Phone, ArrowLeft, CheckCircle2 } from "lucide-react";
import { ROLE_HOME_ROUTES, type UserRole } from "@/lib/constants";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { loginSchema, registerSchema, type LoginFormData, type RegisterFormData } from "@/lib/validations/auth";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialMode?: "login" | "register";
  onLoginSuccess?: () => void;
  redirectOnSuccess?: boolean;
}

export function AuthModal({ isOpen, onClose, initialMode = "login", onLoginSuccess, redirectOnSuccess = true }: AuthModalProps) {
  const [mounted, setMounted] = useState(false);
  const [mode, setMode] = useState<"login" | "register" | "forgot_password">(initialMode);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [forgotEmail, setForgotEmail] = useState("");
  const [isForgotLoading, setIsForgotLoading] = useState(false);
  const [forgotSuccess, setForgotSuccess] = useState(false);
  const router = useRouter();

  useEffect(() => {
    setMounted(true);
  }, []);

  // (Removed from here to avoid TDZ, moved below form declarations)

  // Close on Escape key
  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  // Lock body scroll when modal is open
  React.useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [isOpen]);

  // Login form
  const loginForm = useForm<LoginFormData>({
    resolver: zodResolver(loginSchema),
    defaultValues: {
      email: "",
      password: "",
    },
  });

  // Register form
  const registerForm = useForm<RegisterFormData>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      fullName: "",
      email: "",
      password: "",
      phone: "",
    },
  });

  // Reset forms when modal opens or initialMode changes
  useEffect(() => {
    if (isOpen) {
      setMode(initialMode);
      setError("");
      setIsGoogleLoading(false);
      setForgotSuccess(false);
      setForgotEmail("");
      loginForm.reset();
      registerForm.reset();
    }
  }, [isOpen, initialMode, loginForm.reset, registerForm.reset]);

  async function handleGoogleSignIn() {
    setError("");
    setIsGoogleLoading(true);
    try {
      const supabase = createClient();
      const searchParams = new URLSearchParams(window.location.search);
      const redirectParam = searchParams.get("redirect");
      const currentPath = window.location.pathname;

      let returnPath = "/";
      if (
        redirectParam &&
        redirectParam.startsWith("/") &&
        !redirectParam.startsWith("/auth") &&
        !redirectParam.startsWith("/login") &&
        !redirectParam.startsWith("/register")
      ) {
        returnPath = redirectParam;
      } else if (
        currentPath &&
        currentPath !== "/login" &&
        currentPath !== "/register" &&
        !currentPath.startsWith("/auth")
      ) {
        returnPath = currentPath + (window.location.search || "");
      }

      const callbackUrl = new URL("/auth/callback", window.location.origin);
      if (returnPath && returnPath !== "/") {
        callbackUrl.searchParams.set("next", returnPath);
      }

      const { error: oauthError } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: callbackUrl.toString(),
        },
      });

      if (oauthError) {
        setError(oauthError.message);
        setIsGoogleLoading(false);
      }
    } catch {
      setError("An unexpected error occurred during Google sign in.");
      setIsGoogleLoading(false);
    }
  }

  async function onForgotPasswordSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleanEmail = forgotEmail.trim();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      setError("Please enter a valid email address.");
      return;
    }

    setError("");
    setIsForgotLoading(true);

    try {
      const supabase = createClient();
      const siteUrl =
        process.env.NEXT_PUBLIC_SITE_URL ||
        (typeof window !== "undefined" ? window.location.origin : "");
      const redirectTo = `${siteUrl}/auth/callback?next=/auth/reset-password`;

      const { error: resetError } = await supabase.auth.resetPasswordForEmail(
        cleanEmail,
        { redirectTo }
      );

      if (resetError) {
        const isRateLimit =
          resetError.status === 429 ||
          /rate|limit|security purposes|seconds/i.test(resetError.message);
        if (isRateLimit) {
          setError(
            "For security, please wait a moment before requesting another reset link."
          );
        } else {
          setError(resetError.message || "Failed to send reset link. Please try again.");
        }
        return;
      }

      setForgotSuccess(true);
    } catch {
      setError("An unexpected error occurred. Please try again.");
    } finally {
      setIsForgotLoading(false);
    }
  }

  async function onLoginSubmit(data: LoginFormData) {
    setError("");
    setIsLoading(true);

    try {
      const supabase = createClient();
      const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
        email: data.email,
        password: data.password,
      });

      if (authError) {
        setError(authError.message);
        return;
      }

      if (authData.user) {
        const name = authData.user.user_metadata?.full_name?.split(" ")[0] || "User";
        toast.success(`Welcome ${name}! You are completely logged in.`);

        // Determine target dashboard
        const { data: profile } = await supabase
          .from("profiles")
          .select("role")
          .eq("id", authData.user.id)
          .maybeSingle<{ role: string }>();

        const dbRole = profile?.role;
        const appRole = authData.user.app_metadata?.role;

        // Strict least-privilege default fallback to 'tourist'
        const role = (dbRole || appRole || "tourist") as UserRole;
        const homeRoute = ROLE_HOME_ROUTES[role] || "/";

        if (onLoginSuccess) {
          onLoginSuccess();
        }

        if (redirectOnSuccess) {
          const currentPath = window.location.pathname;
          if (currentPath !== homeRoute) {
            router.push(homeRoute);
          }
        }
        onClose();
      }
    } catch {
      setError("An unexpected error occurred. Please try again.");
    } finally {
      setIsLoading(false);
    }
  }

  async function onRegisterSubmit(data: RegisterFormData) {
    setError("");
    setIsLoading(true);

    try {
      const supabase = createClient();
      const { error: authError, data: authData } = await supabase.auth.signUp({
        email: data.email,
        password: data.password,
        options: {
          data: {
            full_name: data.fullName,
            phone_number: data.phone,
            role: "tourist",
          },
        },
      });

      if (authError) {
        setError(authError.message);
        return;
      }

      if (authData.session) {
        const name = data.fullName.split(" ")[0] || "User";
        toast.success(`Welcome ${name}! Account created and you are completely logged in.`);
        const homeRoute = ROLE_HOME_ROUTES["tourist" as UserRole] || "/";
        if (onLoginSuccess) {
          onLoginSuccess();
        }

        if (redirectOnSuccess) {
          const currentPath = window.location.pathname;
          if (currentPath !== homeRoute) {
            router.push(homeRoute);
          }
        }
        onClose();
      } else {
        toast.success("Registration received! You can now sign in.");
        setMode("login");
        loginForm.setValue("email", data.email);
      }
    } catch {
      setError("An unexpected error occurred during registration.");
    } finally {
      setIsLoading(false);
    }
  }


  if (!isOpen || !mounted) return null;

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 sm:p-6 overflow-y-auto">
      {/* Full Screen Backdrop with Deep Blur across the entire page */}
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-md transition-opacity animate-in fade-in-0 duration-200"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Centered Modal Card */}
      <div
        role="dialog"
        aria-modal="true"
        className="relative z-10 w-full max-w-md my-auto rounded-3xl bg-white p-5 sm:p-7 shadow-2xl ring-1 ring-black/10 max-h-[90vh] overflow-y-auto animate-in zoom-in-95 fade-in-0 duration-200"
      >
        {/* Close Button */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close modal"
          className="absolute right-4 top-4 rounded-full p-2 text-neutral-500 hover:text-black hover:bg-neutral-100 transition-colors"
        >
          <X className="h-5 w-5" />
        </button>

        {/* Brand Header */}
        <div className="text-center space-y-1.5 mb-4">
          <div className="flex justify-center mb-2.5">
            <Logo size="large" />
          </div>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-neutral-900">
            {mode === "login"
              ? "Welcome back"
              : mode === "register"
                ? "Create an account"
                : "Reset password"}
          </h2>
          <p className="text-xs sm:text-sm text-neutral-600">
            {mode === "login"
              ? "Sign in to access your bookings & operator portal"
              : mode === "register"
                ? "Join Panaw — book direct with Bretania's homestays and resorts"
                : "Enter your email to receive a password reset link"}
          </p>
        </div>

        {mode !== "forgot_password" && (
          /* Mode Switcher Tabs */
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-neutral-100 p-1 mb-4">
            <button
              type="button"
              onClick={() => {
                setMode("login");
                setError("");
              }}
              className={`py-2 text-xs font-semibold rounded-lg transition-all ${mode === "login"
                ? "bg-white text-black shadow-xs"
                : "text-neutral-600 hover:text-black"
                }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("register");
                setError("");
              }}
              className={`py-2 text-xs font-semibold rounded-lg transition-all ${mode === "register"
                ? "bg-white text-black shadow-xs"
                : "text-neutral-600 hover:text-black"
                }`}
            >
              Create Account
            </button>
          </div>
        )}

        {/* Global Error Banner */}
        {error && (
          <div className="mb-4 rounded-xl bg-red-50 border border-red-200 p-3 text-xs font-medium text-red-600 flex items-start gap-2">
            <span>{error}</span>
          </div>
        )}

        {mode !== "forgot_password" && (
          <>
            {/* Continue with Google Button */}
            <Button
              type="button"
              variant="outline"
              disabled={isLoading || isGoogleLoading}
              onClick={handleGoogleSignIn}
              className="w-full h-11 rounded-xl border border-neutral-300 hover:bg-neutral-50 hover:border-neutral-400 text-neutral-800 text-xs sm:text-sm font-semibold flex items-center justify-center gap-3 transition-all shadow-xs"
            >
              {isGoogleLoading ? (
                <Loader2 className="h-4 w-4 animate-spin text-neutral-600" />
              ) : (
                <>
                  <GoogleIcon className="h-4 w-4 shrink-0" />
                  <span>Continue with Google</span>
                </>
              )}
            </Button>

            {/* Divider */}
            <div className="relative my-5">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-neutral-200" />
              </div>
              <div className="relative flex justify-center text-xs">
                <span className="bg-white px-2.5 text-neutral-400 font-medium">or continue with email</span>
              </div>
            </div>
          </>
        )}

        {/* LOGIN MODE */}
        {mode === "login" && (
          <div className="space-y-4">
            <Form {...loginForm}>
              <form onSubmit={loginForm.handleSubmit(onLoginSubmit)} className="space-y-4">
                <FormField
                  control={loginForm.control}
                  name="email"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel htmlFor="login-email" className="text-xs font-semibold text-neutral-700">Email Address</FormLabel>
                      <FormControl>
                        <div className="relative">
                          <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-neutral-500" />
                          <Input
                            id="login-email"
                            autoComplete="email"
                            placeholder="email@gmail.com"
                            type="email"
                            className="h-10 pl-9 rounded-xl border-neutral-300 text-xs sm:text-sm focus-visible:ring-black"
                            {...field}
                          />
                        </div>
                      </FormControl>
                      <FormMessage className="text-xs text-red-500" />
                    </FormItem>
                  )}
                />

                <FormField
                  control={loginForm.control}
                  name="password"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel htmlFor="login-password" className="text-xs font-semibold text-neutral-700">Password</FormLabel>
                      <FormControl>
                        <div className="relative">
                          <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-neutral-500" />
                          <Input
                            id="login-password"
                            autoComplete="current-password"
                            type={showPassword ? "text" : "password"}
                            placeholder="••••••••"
                            className="h-10 pl-9 pr-10 rounded-xl border-neutral-300 text-xs sm:text-sm focus-visible:ring-black"
                            {...field}
                          />
                          <button
                            type="button"
                            onClick={() => setShowPassword(!showPassword)}
                            aria-label={showPassword ? "Hide password" : "Show password"}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-neutral-700"
                          >
                            {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                          </button>
                        </div>
                      </FormControl>
                      <FormMessage className="text-xs text-red-500" />
                    </FormItem>
                  )}
                />

                <div className="flex justify-end -mt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setError("");
                      setForgotSuccess(false);
                      const currentEmail = loginForm.getValues("email");
                      if (currentEmail) {
                        setForgotEmail(currentEmail);
                      }
                      setMode("forgot_password");
                    }}
                    className="text-xs font-medium text-neutral-500 hover:text-black transition-colors"
                  >
                    Forgot password?
                  </button>
                </div>

                <Button
                  type="submit"
                  disabled={isLoading || isGoogleLoading}
                  className="w-full h-10 rounded-xl bg-black text-white hover:bg-neutral-800 text-xs font-bold transition-all mt-2"
                >
                  {isLoading ? <Loader2 className="h-4 w-4 animate-spin mx-auto" /> : "Sign In to Portal"}
                </Button>
              </form>
            </Form>

          </div>
        )}

        {/* FORGOT PASSWORD MODE */}
        {mode === "forgot_password" && (
          <div className="space-y-4">
            {forgotSuccess ? (
              <div className="space-y-4">
                <div className="rounded-2xl bg-emerald-50 border border-emerald-200/80 p-4 text-emerald-800 text-xs sm:text-sm space-y-1.5 animate-in fade-in-50 duration-200">
                  <div className="flex items-center gap-2 font-semibold text-emerald-900">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                    <span>Check your email</span>
                  </div>
                  <p className="text-neutral-600 text-xs leading-relaxed">
                    If an account exists for this email, we sent a reset link. Please check your inbox and spam folder.
                  </p>
                </div>

                <Button
                  type="button"
                  onClick={() => {
                    setError("");
                    setForgotSuccess(false);
                    setMode("login");
                  }}
                  className="w-full h-10 rounded-xl bg-black text-white hover:bg-neutral-800 text-xs font-bold transition-all"
                >
                  Back to Sign In
                </Button>
              </div>
            ) : (
              <form onSubmit={onForgotPasswordSubmit} className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="forgot-email" className="text-xs font-semibold text-neutral-700">
                    Email Address
                  </label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-neutral-500" />
                    <Input
                      id="forgot-email"
                      autoComplete="email"
                      placeholder="email@gmail.com"
                      type="email"
                      required
                      value={forgotEmail}
                      onChange={(e) => setForgotEmail(e.target.value)}
                      className="h-10 pl-9 rounded-xl border-neutral-300 text-xs sm:text-sm focus-visible:ring-black"
                    />
                  </div>
                </div>

                <Button
                  type="submit"
                  disabled={isForgotLoading}
                  className="w-full h-10 rounded-xl bg-black text-white hover:bg-neutral-800 text-xs font-bold transition-all"
                >
                  {isForgotLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin mx-auto" />
                  ) : (
                    "Send Reset Link"
                  )}
                </Button>

                <div className="text-center pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setError("");
                      setMode("login");
                    }}
                    className="text-xs text-neutral-500 hover:text-black font-semibold transition-colors inline-flex items-center gap-1.5"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>Back to Sign In</span>
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        {/* REGISTER MODE */}
        {mode === "register" && (
          <Form {...registerForm}>
            <form onSubmit={registerForm.handleSubmit(onRegisterSubmit)} className="space-y-3.5">
              <FormField
                control={registerForm.control}
                name="fullName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel htmlFor="register-fullName" className="text-xs font-semibold text-neutral-700">Full Name</FormLabel>
                    <FormControl>
                      <div className="relative">
                        <User className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-neutral-500" />
                        <Input
                          id="register-fullName"
                          autoComplete="name"
                          placeholder="Juan Dela Cruz"
                          className="h-10 pl-9 rounded-xl border-neutral-300 text-xs sm:text-sm focus-visible:ring-black"
                          {...field}
                        />
                      </div>
                    </FormControl>
                    <FormMessage className="text-xs text-red-500" />
                  </FormItem>
                )}
              />

              <FormField
                control={registerForm.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel htmlFor="register-email" className="text-xs font-semibold text-neutral-700">Email Address</FormLabel>
                    <FormControl>
                      <div className="relative">
                        <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-neutral-500" />
                        <Input
                          id="register-email"
                          autoComplete="email"
                          placeholder="you@example.com"
                          type="email"
                          className="h-10 pl-9 rounded-xl border-neutral-300 text-xs sm:text-sm focus-visible:ring-black"
                          {...field}
                        />
                      </div>
                    </FormControl>
                    <FormMessage className="text-xs text-red-500" />
                  </FormItem>
                )}
              />

              <FormField
                control={registerForm.control}
                name="phone"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel htmlFor="register-phone" className="text-xs font-semibold text-neutral-700">Phone Number (Optional)</FormLabel>
                    <FormControl>
                      <div className="relative">
                        <Phone className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-neutral-500" />
                        <Input
                          id="register-phone"
                          autoComplete="tel"
                          placeholder="0912 345 6789"
                          className="h-10 pl-9 rounded-xl border-neutral-300 text-xs sm:text-sm focus-visible:ring-black"
                          {...field}
                        />
                      </div>
                    </FormControl>
                    <FormMessage className="text-xs text-red-500" />
                  </FormItem>
                )}
              />

              <FormField
                control={registerForm.control}
                name="password"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel htmlFor="register-password" className="text-xs font-semibold text-neutral-700">Password</FormLabel>
                    <FormControl>
                      <div className="relative">
                        <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-neutral-500" />
                        <Input
                          id="register-password"
                          autoComplete="new-password"
                          type={showPassword ? "text" : "password"}
                          placeholder="Min. 8 characters"
                          className="h-10 pl-9 pr-10 rounded-xl border-neutral-300 text-xs sm:text-sm focus-visible:ring-black"
                          {...field}
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword(!showPassword)}
                          aria-label={showPassword ? "Hide password" : "Show password"}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-neutral-700"
                        >
                          {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </FormControl>
                    <FormMessage className="text-xs text-red-500" />
                  </FormItem>
                )}
              />

              <Button
                type="submit"
                disabled={isLoading || isGoogleLoading}
                className="w-full h-10 rounded-xl bg-black text-white hover:bg-neutral-800 text-xs font-bold transition-all mt-3"
              >
                {isLoading ? <Loader2 className="h-4 w-4 animate-spin mx-auto" /> : "Complete Registration"}
              </Button>

              <p className="text-[11px] text-center text-neutral-500 leading-relaxed pt-2">
                By registering, you agree to our{" "}
                <Link
                  href="/terms"
                  target="_blank"
                  className="underline hover:text-black font-medium"
                >
                  Terms of Service
                </Link>
                ,{" "}
                <Link
                  href="/privacy"
                  target="_blank"
                  className="underline hover:text-black font-medium"
                >
                  Privacy Policy
                </Link>
                , and{" "}
                <Link
                  href="/cookies"
                  target="_blank"
                  className="underline hover:text-black font-medium"
                >
                  Cookie Policy
                </Link>
                .
              </p>
            </form>
          </Form>
        )}
      </div>
    </div>,
    document.body
  );
}

function GoogleIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.8-2.4 3.66v3.05h3.88c2.27-2.09 3.66-5.17 3.66-9.15z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.1-6.72-4.94H1.24v3.15C3.26 21.36 7.34 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.26c-.25-.72-.38-1.49-.38-2.26s.13-1.54.38-2.26V6.59H1.24C.45 8.16 0 9.97 0 12c0 2.03.45 3.84 1.24 5.41l4.04-3.15z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.34 0 3.26 2.64 1.24 6.59l4.04 3.15c.95-2.84 3.6-4.99 6.72-4.99z"
      />
    </svg>
  );
}

