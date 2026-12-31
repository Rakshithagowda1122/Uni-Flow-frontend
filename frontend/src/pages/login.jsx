import React, { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import { Eye, EyeOff, ArrowLeft } from "lucide-react";
import { apiRequest, checkApiHealth, setClientUser } from "../api/client.js";

const SEMESTER_OPTIONS = [
  "Semester 1",
  "Semester 2",
  "Semester 3",
  "Semester 4",
  "Semester 5",
  "Semester 6",
  "Semester 7",
  "Semester 8",
];

const ROLE_LABELS = {
  student: "Student",
  faculty: "Faculty",
  admin: "Admin",
};

const ROLE_PATHS = {
  student: "/student",
  faculty: "/faculty",
  admin: "/admin",
};

export default function Login({ initialMode = "login" }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [apiStatus, setApiStatus] = useState("CHECKING");

  const queryRole = (searchParams.get("role") || "").toLowerCase();
  const validInitialRole =
    initialMode === "register"
      ? queryRole === "faculty"
        ? "faculty"
        : "student"
      : ["student", "faculty", "admin"].includes(queryRole)
        ? queryRole
        : "student";

  const mode = initialMode;
  const [selectedRole, setSelectedRole] = useState(validInitialRole);
  const activeRole = mode === "register" && selectedRole === "admin" ? "student" : selectedRole;

  // Dynamic campus & department catalogs from backend
  const [campuses, setCampuses] = useState([]);
  const [collegeSlug, setCollegeSlug] = useState("");
  const [departments, setDepartments] = useState([]);
  const [useCustomDepartment, setUseCustomDepartment] = useState(false);

  // Shared auth fields
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  // Registration fields
  const [fullName, setFullName] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [institutionalId, setInstitutionalId] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  const [departmentName, setDepartmentName] = useState("");
  const [semester, setSemester] = useState("Semester 1");

  // Forgot / Reset Password states
  const [showForgotPassword, setShowForgotPassword] = useState(false);
  const [resetStep, setResetStep] = useState("request");
  const [resetToken, setResetToken] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [devResetTokenIssued, setDevResetTokenIssued] = useState(false);
  const [successMessage, setSuccessMessage] = useState("");

  const [errorMessage, setErrorMessage] = useState(() => {
    const logoutError = sessionStorage.getItem("uniflow_logout_error") || "";
    sessionStorage.removeItem("uniflow_logout_error");
    return logoutError;
  });

  // Scan & Authentication States
  const [isScanning, setIsScanning] = useState(false);
  const [scanStepText, setScanStepText] = useState("");
  const [scanSuccess, setScanSuccess] = useState(false);

  useEffect(() => {
    let active = true;
    checkApiHealth()
      .then((data) => {
        if (!active) return;
        if (
          data?.database === "connected" ||
          data?.database === "ok" ||
          data?.status === "ok"
        ) {
          setApiStatus("API + DB ONLINE");
        } else {
          setApiStatus("API ONLINE (DB DEGRADED)");
        }
      })
      .catch(() => {
        if (active) setApiStatus("API OFFLINE");
      });

    apiRequest("/auth/campuses")
      .then((list) => {
        if (!active || !Array.isArray(list)) return;
        setCampuses(list);
        if (list.length > 0) {
          setCollegeSlug((current) =>
            list.some((campus) => campus.slug === current)
              ? current
              : list[0].slug,
          );
        }
      })
      .catch(() => {
        // Campus catalog is optional; user can still authenticate by email/password
      });

    return () => {
      active = false;
    };
  }, []);

  // Load departments whenever campus changes
  useEffect(() => {
    if (!collegeSlug) return;
    let active = true;
    apiRequest(`/auth/campuses/${encodeURIComponent(collegeSlug)}/departments`)
      .then((list) => {
        if (!active || !Array.isArray(list)) return;
        setDepartments(list);
        if (list.length > 0) {
          setUseCustomDepartment(false);
          setDepartmentId((current) =>
            list.some((dept) => dept.id === current) ? current : list[0].id,
          );
        } else {
          setUseCustomDepartment(true);
          setDepartmentId("");
        }
      })
      .catch(() => {
        if (active) {
          setDepartments([]);
          setUseCustomDepartment(true);
        }
      });

    return () => {
      active = false;
    };
  }, [collegeSlug]);

  const activeCampus = campuses.find((campus) => campus.slug === collegeSlug);
  const activeDepartment = departments.find((dept) => dept.id === departmentId);

  // Dynamic preview for the boarding pass card
  const previewName =
    mode === "register" && fullName.trim()
      ? fullName.trim()
      : email.trim()
        ? email.split("@")[0].replace(/[._-]/g, " ")
        : "Portal User";

  const previewInitials =
    previewName
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => word[0]?.toUpperCase())
      .join("")
      .slice(0, 2) || "UF";

  const handleModeSwitch = (nextMode) => {
    setShowForgotPassword(false);
    setResetStep("request");
    setErrorMessage("");
    setSuccessMessage("");
    setScanSuccess(false);
    if (nextMode === "register" && selectedRole === "admin") {
      setSelectedRole("student");
    }
    navigate(nextMode === "register" ? "/register" : "/login", { replace: true });
  };

  const openForgotPassword = () => {
    setShowForgotPassword(true);
    setResetStep("request");
    setResetToken("");
    setNewPassword("");
    setConfirmNewPassword("");
    setDevResetTokenIssued(false);
    setErrorMessage("");
    setSuccessMessage("");
    setScanSuccess(false);
  };

  const closeForgotPassword = () => {
    setShowForgotPassword(false);
    setResetStep("request");
    setErrorMessage("");
    setDevResetTokenIssued(false);
  };

  const handleRequestReset = async () => {
    const trimmedEmail = email.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmedEmail)) {
      setErrorMessage("Please enter a valid registered email address.");
      return;
    }
    setErrorMessage("");
    setSuccessMessage("");
    setIsScanning(true);
    setScanStepText("GENERATING RESET TOKEN...");
    try {
      const payload = { email: trimmedEmail };
      if (collegeSlug.trim()) payload.college_slug = collegeSlug.trim();
      const res = await apiRequest("/auth/forgot-password", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (res?.reset_token) {
        setResetToken(res.reset_token);
        setDevResetTokenIssued(true);
        setSuccessMessage(
          "Reset token generated for local testing and filled in below. Set your new password now.",
        );
      } else {
        setDevResetTokenIssued(false);
        setSuccessMessage(
          res?.message ||
            "If an active account matches that email, a reset token has been issued.",
        );
      }
      setResetStep("confirm");
    } catch (error) {
      setErrorMessage(
        error.message || "Unable to request a password reset right now.",
      );
    } finally {
      setIsScanning(false);
    }
  };

  const handleConfirmReset = async () => {
    if (resetToken.trim().length < 16) {
      setErrorMessage("Please enter a valid password reset token.");
      return;
    }
    if (newPassword.length < 6) {
      setErrorMessage("New password must be at least 6 characters long.");
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setErrorMessage("New passwords do not match.");
      return;
    }
    setErrorMessage("");
    setSuccessMessage("");
    setIsScanning(true);
    setScanStepText("UPDATING PASSWORD...");
    try {
      const payload = {
        token: resetToken.trim(),
        new_password: newPassword,
      };
      if (collegeSlug.trim()) payload.college_slug = collegeSlug.trim();
      const res = await apiRequest("/auth/reset-password", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setScanSuccess(true);
      setSuccessMessage(
        res?.message ||
          "Your password has been reset successfully. Sign in with your new password.",
      );
      setPassword("");
      setNewPassword("");
      setConfirmNewPassword("");
      setResetToken("");
      setDevResetTokenIssued(false);
      setShowForgotPassword(false);
      setResetStep("request");
    } catch (error) {
      setErrorMessage(
        error.message || "Invalid or expired password reset token.",
      );
    } finally {
      setIsScanning(false);
    }
  };

  const handleRoleChange = (role) => {
    setSelectedRole(role);
    setErrorMessage("");
    setScanSuccess(false);
  };

  const handleLogin = async () => {
    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !password) {
      setErrorMessage("Please enter your registered email address and password.");
      return;
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmedEmail)) {
      setErrorMessage("Please enter a valid email address (for example: name@gmail.com).");
      return;
    }

    setErrorMessage("");
    setIsScanning(true);
    setScanSuccess(false);
    setScanStepText("VERIFYING CREDENTIALS...");

    try {
      const payload = {
        email: email.trim().toLowerCase(),
        password,
        role: activeRole.toUpperCase(),
      };
      if (collegeSlug.trim()) {
        payload.college_slug = collegeSlug.trim();
      }

      const data = await apiRequest("/auth/login", {
        method: "POST",
        body: JSON.stringify(payload),
      });

      if (!data?.user || typeof data.user.role !== "string") {
        throw new Error(
          "Invalid response received from authentication server.",
        );
      }

      if (data.token) {
        localStorage.setItem("token", data.token);
      }
      setClientUser(data.user);

      setScanStepText("ACCESS GRANTED. INITIALIZING PORTAL...");
      setScanSuccess(true);

      const targetPath =
        ROLE_PATHS[data.user.role.toLowerCase()] || ROLE_PATHS[activeRole];
      setTimeout(() => {
        navigate(targetPath, { replace: true });
      }, 400);
    } catch (error) {
      localStorage.removeItem("token");
      localStorage.removeItem("user");
      setScanSuccess(false);
      setErrorMessage(error.message || "Invalid email address or password.");
    } finally {
      setIsScanning(false);
    }
  };

  const handleRegister = async () => {
    const trimmedName = fullName.trim();
    const trimmedEmail = email.trim().toLowerCase();
    const trimmedId = institutionalId.trim();
    const trimmedDeptName = departmentName.trim();

    if (trimmedName.length < 2) {
      setErrorMessage("Please enter your full name (at least 2 characters).");
      return;
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmedEmail)) {
      setErrorMessage("Please enter a valid email address.");
      return;
    }
    if (!trimmedId) {
      setErrorMessage(
        activeRole === "student"
          ? "Please enter your Student ID."
          : "Please enter your Faculty ID.",
      );
      return;
    }
    if (useCustomDepartment ? !trimmedDeptName : !departmentId) {
      setErrorMessage("Please select or enter your department.");
      return;
    }
    if (activeRole === "student" && !semester) {
      setErrorMessage("Please select your current semester.");
      return;
    }
    if (password.length < 6) {
      setErrorMessage("Password must be at least 6 characters long.");
      return;
    }
    if (password !== confirmPassword) {
      setErrorMessage("Passwords do not match. Please re-enter them.");
      return;
    }

    setErrorMessage("");
    setIsScanning(true);
    setScanSuccess(false);
    setScanStepText("CREATING YOUR ACCOUNT...");

    try {
      const payload = {
        full_name: trimmedName,
        email: trimmedEmail,
        password,
        role: activeRole.toUpperCase(),
        institutional_id: trimmedId,
      };
      if (collegeSlug.trim()) {
        payload.college_slug = collegeSlug.trim();
      }
      if (useCustomDepartment) {
        payload.department_name = trimmedDeptName;
      } else {
        payload.department_id = departmentId;
      }
      if (activeRole === "student") {
        payload.semester = semester;
      }

      const data = await apiRequest("/auth/register", {
        method: "POST",
        body: JSON.stringify(payload),
      });

      if (!data?.user || typeof data.user.role !== "string") {
        throw new Error("Invalid response received from registration server.");
      }

      if (data.token) {
        localStorage.setItem("token", data.token);
      }
      setClientUser(data.user);

      setScanStepText("ACCOUNT CREATED. LAUNCHING DASHBOARD...");
      setScanSuccess(true);

      const targetPath =
        ROLE_PATHS[data.user.role.toLowerCase()] || ROLE_PATHS[activeRole];
      setTimeout(() => {
        navigate(targetPath, { replace: true });
      }, 450);
    } catch (error) {
      localStorage.removeItem("token");
      localStorage.removeItem("user");
      setScanSuccess(false);
      setErrorMessage(
        error.message || "Unable to complete registration. Please try again.",
      );
    } finally {
      setIsScanning(false);
    }
  };

  const handleSubmit = (event) => {
    event?.preventDefault();
    if (isScanning) return;
    if (showForgotPassword) {
      if (resetStep === "request") {
        void handleRequestReset();
      } else {
        void handleConfirmReset();
      }
      return;
    }
    if (mode === "register") {
      void handleRegister();
    } else {
      void handleLogin();
    }
  };

  const roleTabs =
    mode === "register"
      ? [
          { key: "student", label: "Student" },
          { key: "faculty", label: "Faculty" },
        ]
      : [
          { key: "student", label: "Student" },
          { key: "faculty", label: "Faculty" },
          { key: "admin", label: "Admin" },
        ];

  const inputClass =
    "w-full bg-slate-950 border border-slate-800 focus:border-cyan-400 rounded-lg p-2.5 text-xs font-mono text-cyan-200 placeholder-slate-600 focus:outline-none focus:ring-1 focus:ring-cyan-400/40 transition-all";

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4 sm:p-6 relative overflow-hidden font-sans">
      {/* Background Ambient Pulses */}
      <div className="absolute top-1/3 left-1/4 w-96 h-96 bg-cyan-500/10 rounded-full blur-[120px] pointer-events-none" />
      <div className="absolute bottom-1/3 right-1/4 w-96 h-96 bg-blue-600/10 rounded-full blur-[120px] pointer-events-none" />

      {/* Grid Pattern Overlay */}
      <div className="absolute inset-0 bg-[linear-gradient(to_right,#0f172a_1px,transparent_1px),linear-gradient(to_bottom,#0f172a_1px,transparent_1px)] bg-[size:4rem_4rem] [mask-image:radial-gradient(ellipse_60%_50%_at_50%_50%,#000_70%,transparent_100%)] opacity-30 pointer-events-none" />

      {/* Main Terminal Shell */}
      <div className="flex flex-col lg:flex-row gap-6 max-w-5xl w-full z-10">
        {/* LEFT PANEL: AUTHENTICATION & REGISTRATION DECK */}
        <form
          noValidate
          onSubmit={handleSubmit}
          className="flex-1 bg-slate-900/85 backdrop-blur-md border border-slate-800 rounded-2xl p-6 flex flex-col justify-between shadow-2xl"
        >
          <div>
            {/* Header */}
            <div className="flex justify-between items-start gap-4 mb-5">
              <div>
                <Link
                  to="/"
                  className="inline-flex items-center gap-1 text-[10px] font-mono text-slate-400 hover:text-cyan-300 mb-2 transition-colors"
                >
                  <ArrowLeft size={12} /> BACK TO HOME
                </Link>
                <div className="flex items-center gap-2">
                  <span className="bg-cyan-500/10 text-cyan-400 border border-cyan-400/20 text-[10px] font-mono px-2 py-0.5 rounded tracking-wide">
                    {mode === "register" ? "ACCOUNT REGISTRATION" : "PORTAL SIGN IN"}
                  </span>
                </div>
                <h1 className="text-xl font-black tracking-wider text-white mt-1.5">
                  UNIFLOW
                </h1>
                <p className="text-xs text-slate-400">
                  {mode === "register"
                    ? "Create your personal Student or Faculty portal account"
                    : "Multi-User College Management & Student Service Portal"}
                </p>
              </div>
              <div className="text-right font-mono shrink-0">
                <span
                  className={`text-[10px] block font-semibold ${
                    apiStatus === "API + DB ONLINE"
                      ? "text-emerald-400"
                      : apiStatus === "CHECKING"
                        ? "text-amber-400"
                        : "text-rose-400"
                  }`}
                >
                  {apiStatus}
                </span>
                <span className="text-[10px] text-slate-500">
                  SECURE AUTH
                </span>
              </div>
            </div>

            {/* Mode Switch: Sign In vs Register */}
            {!showForgotPassword && (
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-950/90 border border-slate-800 rounded-xl mb-4">
              <button
                type="button"
                onClick={() => handleModeSwitch("login")}
                className={`py-2 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                  mode === "login"
                    ? "bg-slate-800 text-white shadow"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => handleModeSwitch("register")}
                className={`py-2 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                  mode === "register"
                    ? "bg-slate-800 text-cyan-300 shadow"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Create Account
              </button>
            </div>
            )}

            {/* Forgot Password Banner */}
            {showForgotPassword && (
              <div className="mb-4 rounded-xl border border-cyan-500/30 bg-cyan-500/10 p-3 flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-bold text-cyan-300">
                    {resetStep === "request" ? "Forgot Password" : "Set New Password"}
                  </p>
                  <p className="text-[11px] text-slate-300 mt-0.5">
                    {resetStep === "request"
                      ? "Select your institution and enter your registered email address."
                      : "Enter your reset token and choose a new password."}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={closeForgotPassword}
                  className="shrink-0 text-[10px] font-mono text-cyan-300 hover:text-white border border-cyan-400/30 px-2.5 py-1 rounded-lg cursor-pointer"
                >
                  Back
                </button>
              </div>
            )}

            {/* Role Selector Tabs */}
            {!showForgotPassword && (
            <div className="flex gap-2 p-1 bg-slate-950 border border-slate-800 rounded-xl mb-5 relative">
              {roleTabs.map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => handleRoleChange(key)}
                  className="flex-1 py-2 text-xs font-semibold relative rounded-lg text-center transition-colors cursor-pointer"
                >
                  {activeRole === key && (
                    <motion.div
                      layoutId="roleActiveBubble"
                      className="absolute inset-0 bg-cyan-500/20 border border-cyan-400/50 rounded-lg shadow-[0_0_12px_rgba(6,182,212,0.25)]"
                      transition={{
                        type: "spring",
                        stiffness: 400,
                        damping: 30,
                      }}
                    />
                  )}
                  <span
                    className={
                      activeRole === key
                        ? "text-cyan-300 font-bold z-10 relative"
                        : "text-slate-400 z-10 relative hover:text-slate-200"
                    }
                  >
                    {label}
                  </span>
                </button>
              ))}
            </div>
            )}

            {/* Form Inputs */}
            <div className="space-y-3.5">
              {/* Campus Selector (Dynamic from database) */}
              {campuses.length > 1 && (
                <div>
                  <div className="flex justify-between text-[10px] text-slate-400 mb-1 font-mono">
                    <span>COLLEGE / CAMPUS</span>
                    <span className="text-cyan-400">SELECT INSTITUTION</span>
                  </div>
                  <select
                    value={collegeSlug}
                    onChange={(e) => setCollegeSlug(e.target.value)}
                    className={inputClass}
                  >
                    {campuses.map((campus) => (
                      <option key={campus.id} value={campus.slug}>
                        {campus.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {campuses.length === 1 && (
                <div className="flex items-center justify-between rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2 text-[11px]">
                  <span className="text-slate-400 font-mono">CAMPUS</span>
                  <span className="text-slate-200 font-medium">
                    {campuses[0].name}
                  </span>
                </div>
              )}

              {!showForgotPassword && mode === "register" && (
                <>
                  <div className="grid gap-3.5 sm:grid-cols-2">
                    <div>
                      <label className="block text-[10px] text-slate-400 mb-1 font-mono">
                        FULL NAME
                      </label>
                      <input
                        type="text"
                        required
                        maxLength={150}
                        placeholder={
                          activeRole === "faculty"
                            ? "e.g. Dr. Priya Nair"
                            : "e.g. Aarav Kumar"
                        }
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-slate-400 mb-1 font-mono">
                        {activeRole === "student" ? "STUDENT ID" : "FACULTY ID"}
                      </label>
                      <input
                        type="text"
                        required
                        maxLength={64}
                        placeholder={
                          activeRole === "student"
                            ? "e.g. STU2026001"
                            : "e.g. FAC2026001"
                        }
                        value={institutionalId}
                        onChange={(e) => setInstitutionalId(e.target.value)}
                        className={inputClass}
                      />
                    </div>
                  </div>

                  <div
                    className={`grid gap-3.5 ${
                      activeRole === "student" ? "sm:grid-cols-2" : "grid-cols-1"
                    }`}
                  >
                    <div>
                      <div className="flex justify-between text-[10px] text-slate-400 mb-1 font-mono">
                        <span>DEPARTMENT</span>
                        {departments.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setUseCustomDepartment((prev) => !prev)}
                            className="text-cyan-400 hover:text-cyan-300 cursor-pointer"
                          >
                            {useCustomDepartment ? "Choose list" : "+ Other"}
                          </button>
                        )}
                      </div>
                      {useCustomDepartment || departments.length === 0 ? (
                        <input
                          type="text"
                          required
                          maxLength={150}
                          placeholder="e.g. Computer Science"
                          value={departmentName}
                          onChange={(e) => setDepartmentName(e.target.value)}
                          className={inputClass}
                        />
                      ) : (
                        <select
                          required
                          value={departmentId}
                          onChange={(e) => setDepartmentId(e.target.value)}
                          className={inputClass}
                        >
                          {departments.map((dept) => (
                            <option key={dept.id} value={dept.id}>
                              {dept.name} ({dept.code})
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    {activeRole === "student" && (
                      <div>
                        <label className="block text-[10px] text-slate-400 mb-1 font-mono">
                          SEMESTER
                        </label>
                        <select
                          required
                          value={semester}
                          onChange={(e) => setSemester(e.target.value)}
                          className={inputClass}
                        >
                          {SEMESTER_OPTIONS.map((sem) => (
                            <option key={sem} value={sem}>
                              {sem}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                </>
              )}

              {(!showForgotPassword || resetStep === "request") && (
              <div>
                <div className="flex justify-between text-[10px] text-slate-400 mb-1 font-mono">
                  <span>EMAIL ADDRESS</span>
                  <span className="text-cyan-400">
                    {showForgotPassword
                      ? "ACCOUNT RECOVERY"
                      : `${ROLE_LABELS[activeRole].toUpperCase()} ACCOUNT`}
                  </span>
                </div>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  placeholder={
                    activeRole === "admin"
                      ? "admin@institution.edu"
                      : activeRole === "faculty"
                        ? "faculty@gmail.com"
                        : "name@gmail.com"
                  }
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={inputClass}
                />
              </div>
              )}

              {showForgotPassword && resetStep === "confirm" && (
                <div className="space-y-3.5">
                  <div>
                    <div className="flex justify-between text-[10px] text-slate-400 mb-1 font-mono">
                      <span>RESET TOKEN</span>
                      {devResetTokenIssued && (
                        <span className="text-emerald-400">AUTO-FILLED (LOCAL DEV)</span>
                      )}
                    </div>
                    <input
                      type="text"
                      required
                      placeholder="Paste your password reset token"
                      value={resetToken}
                      onChange={(e) => setResetToken(e.target.value)}
                      className={inputClass}
                    />
                  </div>
                  <div className="grid gap-3.5 sm:grid-cols-2">
                    <div>
                      <label className="block text-[10px] text-slate-400 mb-1 font-mono">
                        NEW PASSWORD
                      </label>
                      <input
                        type={showPassword ? "text" : "password"}
                        required
                        minLength={6}
                        autoComplete="new-password"
                        placeholder="Min. 6 characters"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-slate-400 mb-1 font-mono">
                        CONFIRM NEW PASSWORD
                      </label>
                      <input
                        type={showPassword ? "text" : "password"}
                        required
                        minLength={6}
                        autoComplete="new-password"
                        placeholder="Re-enter password"
                        value={confirmNewPassword}
                        onChange={(e) => setConfirmNewPassword(e.target.value)}
                        className={inputClass}
                      />
                    </div>
                  </div>
                </div>
              )}

              {!showForgotPassword && (
              <div
                className={`grid gap-3.5 ${
                  mode === "register" ? "sm:grid-cols-2" : "grid-cols-1"
                }`}
              >
                <div>
                  <div className="flex justify-between items-center text-[10px] text-slate-400 mb-1 font-mono">
                    <label>PASSWORD</label>
                    {mode === "login" && (
                      <button
                        type="button"
                        onClick={openForgotPassword}
                        className="text-cyan-400 hover:text-cyan-300 cursor-pointer"
                      >
                        Forgot password?
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <input
                      type={showPassword ? "text" : "password"}
                      required
                      autoComplete={
                        mode === "register" ? "new-password" : "current-password"
                      }
                      placeholder={
                        mode === "register"
                          ? "Min. 6 characters"
                          : "Enter your password"
                      }
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className={`${inputClass} pr-10`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 cursor-pointer"
                    >
                      {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                </div>

                {mode === "register" && (
                  <div>
                    <label className="block text-[10px] text-slate-400 mb-1 font-mono">
                      CONFIRM PASSWORD
                    </label>
                    <input
                      type={showPassword ? "text" : "password"}
                      required
                      autoComplete="new-password"
                      placeholder="Re-enter password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className={inputClass}
                    />
                  </div>
                )}
              </div>
              )}

              {/* Info note for Admin accounts */}
              {!showForgotPassword && mode === "register" && (
                <p className="text-[11px] text-slate-500">
                  Administrator accounts are managed and provisioned directly by authorized college administrators.
                </p>
              )}

              {/* Success message */}
              <AnimatePresence>
                {successMessage && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0 }}
                    role="status"
                    className="text-xs text-emerald-300 font-mono bg-emerald-500/10 border border-emerald-500/30 p-2.5 rounded-lg"
                  >
                    {successMessage}
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Error messages */}
              <AnimatePresence>
                {errorMessage && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0 }}
                    role="alert"
                    className="text-xs text-rose-300 font-mono bg-rose-500/10 border border-rose-500/30 p-2.5 rounded-lg flex items-center gap-2"
                  >
                    <span>!</span>
                    <span>{errorMessage}</span>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>

          {/* Submit Button */}
          <div className="mt-6 space-y-3">
            <motion.button
              type="submit"
              whileHover={{ scale: 1.01 }}
              whileTap={{ scale: 0.98 }}
              disabled={isScanning}
              className={`w-full py-3 rounded-xl font-mono text-xs font-bold transition-all flex justify-center items-center gap-2 cursor-pointer relative overflow-hidden ${
                scanSuccess
                  ? "bg-emerald-400 text-slate-950 shadow-[0_0_20px_rgba(52,211,153,0.4)]"
                  : isScanning
                    ? "bg-cyan-500 text-slate-950 cursor-wait"
                    : "bg-gradient-to-r from-cyan-400 to-cyan-500 hover:from-cyan-300 hover:to-cyan-400 text-slate-950 shadow-lg shadow-cyan-500/20"
              }`}
            >
              {isScanning ? (
                <span className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-slate-950 animate-ping" />
                  {scanStepText}
                </span>
              ) : showForgotPassword ? (
                resetStep === "request" ? (
                  <>SEND RESET TOKEN {"\u2922"}</>
                ) : (
                  <>RESET PASSWORD {"\u2922"}</>
                )
              ) : mode === "register" ? (
                <>
                  REGISTER AS {ROLE_LABELS[activeRole].toUpperCase()} {"\u2922"}
                </>
              ) : (
                <>
                  SIGN IN TO {ROLE_LABELS[activeRole].toUpperCase()} PORTAL {"\u2922"}
                </>
              )}
            </motion.button>

            <p className="text-center text-xs text-slate-400">
              {showForgotPassword ? (
                <button
                  type="button"
                  onClick={closeForgotPassword}
                  className="text-cyan-400 hover:text-cyan-300 font-semibold cursor-pointer"
                >
                  Back to Sign In
                </button>
              ) : mode === "register" ? (
                <>
                  Already have an account?{" "}
                  <button
                    type="button"
                    onClick={() => handleModeSwitch("login")}
                    className="text-cyan-400 hover:text-cyan-300 font-semibold cursor-pointer"
                  >
                    Sign in here
                  </button>
                </>
              ) : (
                <>
                  New student or faculty member?{" "}
                  <button
                    type="button"
                    onClick={() => handleModeSwitch("register")}
                    className="text-cyan-400 hover:text-cyan-300 font-semibold cursor-pointer"
                  >
                    Create an account
                  </button>
                </>
              )}
            </p>
          </div>

          <div className="flex justify-between text-[10px] font-mono text-slate-600 mt-4 border-t border-slate-800 pt-2">
            <span>
              {mode === "register"
                ? "PBKDF2-SHA256 Password Hashing"
                : "Role-Based Access Control"}
            </span>
            <span>Status: {apiStatus}</span>
          </div>
        </form>

        {/* RIGHT PANEL: HOLOGRAM BOARDING PASS */}
        <motion.div
          animate={
            isScanning
              ? { borderColor: ["#1e293b", "#06b6d4", "#10b981", "#1e293b"] }
              : {}
          }
          transition={{ duration: 1.5, repeat: isScanning ? Infinity : 0 }}
          className={`w-full lg:w-80 bg-slate-900/90 backdrop-blur-md border rounded-2xl p-5 flex flex-col justify-between relative shadow-2xl overflow-hidden transition-colors ${
            scanSuccess
              ? "border-emerald-400/80 shadow-[0_0_25px_rgba(52,211,153,0.2)]"
              : "border-slate-800"
          }`}
        >
          {/* Laser Scanning Animation */}
          {isScanning && (
            <>
              <motion.div
                initial={{ top: "0%" }}
                animate={{ top: ["0%", "98%", "0%"] }}
                transition={{
                  duration: 1.2,
                  repeat: Infinity,
                  ease: "easeInOut",
                }}
                className="absolute inset-x-0 h-1 bg-gradient-to-r from-transparent via-cyan-400 to-transparent shadow-[0_0_15px_#06b6d4,0_0_30px_#06b6d4] z-30 pointer-events-none"
              />
              <motion.div
                initial={{ top: "-30%" }}
                animate={{ top: ["-20%", "80%", "-20%"] }}
                transition={{
                  duration: 1.2,
                  repeat: Infinity,
                  ease: "easeInOut",
                }}
                className="absolute inset-x-0 h-28 bg-gradient-to-b from-cyan-400/15 to-transparent z-20 pointer-events-none"
              />
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 0.6 }}
                className="absolute inset-0 bg-[radial-gradient(#06b6d4_1px,transparent_1px)] [background-size:16px_16px] z-10 pointer-events-none"
              />
            </>
          )}

          {/* Pass Top Data */}
          <div className="space-y-4 relative z-10">
            <div className="flex justify-between items-start">
              <div>
                <p className="text-[10px] text-slate-500 font-mono">
                  {mode === "register" ? "NEW CREDENTIAL" : "BOARDING PASS"}
                </p>
                <h2 className="text-sm font-bold text-slate-100 tracking-wider">
                  UNIFLOW PASS
                </h2>
              </div>
              <span
                className={`text-[9px] px-2 py-0.5 rounded font-mono uppercase transition-colors ${
                  scanSuccess
                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-400/40"
                    : "bg-cyan-500/10 text-cyan-300 border border-cyan-400/20"
                }`}
              >
                {scanSuccess ? "VERIFIED" : `${activeRole} ${mode === "register" ? "NEW" : "LOGIN"}`}
              </span>
            </div>

            {/* Gate Matrix */}
            <div className="grid grid-cols-3 border border-slate-800 bg-slate-950 rounded-lg p-2 text-center text-[10px] font-mono">
              <div>
                <p className="text-slate-500 text-[8px]">ROLE</p>
                <p className="text-cyan-400 font-bold uppercase">
                  {activeRole}
                </p>
              </div>
              <div className="border-x border-slate-800">
                <p className="text-slate-500 text-[8px]">ACCESS</p>
                <p className="text-cyan-400 font-bold">RBAC</p>
              </div>
              <div>
                <p className="text-slate-500 text-[8px]">PORTAL</p>
                <p className="text-cyan-400 font-bold">
                  {activeRole === "student"
                    ? "STU"
                    : activeRole === "faculty"
                      ? "FAC"
                      : "ADM"}
                </p>
              </div>
            </div>

            {/* Dynamic Card User Info */}
            <div className="flex items-center gap-3 p-3 bg-slate-950 rounded-xl border border-slate-800">
              <div className="w-11 h-11 bg-cyan-500/10 border border-cyan-400/30 rounded-xl flex items-center justify-center font-black text-cyan-300 text-sm shadow-[0_0_8px_rgba(6,182,212,0.15)]">
                {previewInitials}
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="font-bold text-white text-xs truncate capitalize">
                  {previewName}
                </h3>
                <p className="text-[10px] text-slate-400 capitalize truncate">
                  {ROLE_LABELS[activeRole]} account
                </p>
                <p className="text-[8px] text-slate-500 font-mono truncate">
                  {activeCampus?.name || "UniFlow Campus Network"}
                </p>
              </div>
            </div>

            {/* Dynamic Metadata Row */}
            <div className="grid grid-cols-2 p-2.5 bg-slate-950 border border-slate-800 rounded-lg text-center text-[10px] font-mono gap-2">
              <div>
                <p className="text-slate-500 text-[8px]">
                  {mode === "register"
                    ? activeRole === "student"
                      ? "STUDENT ID"
                      : "FACULTY ID"
                    : "ACCOUNT TYPE"}
                </p>
                <p className="text-slate-300 font-semibold truncate">
                  {mode === "register"
                    ? institutionalId.trim() || "PENDING"
                    : ROLE_LABELS[activeRole].toUpperCase()}
                </p>
              </div>
              <div className="border-l border-slate-800 pl-2">
                <p className="text-slate-500 text-[8px]">
                  {mode === "register"
                    ? activeRole === "student"
                      ? "SEMESTER"
                      : "DEPARTMENT"
                    : "SESSION"}
                </p>
                <p className="text-slate-300 font-semibold truncate">
                  {mode === "register"
                    ? activeRole === "student"
                      ? semester
                      : (useCustomDepartment
                          ? departmentName.trim()
                          : activeDepartment?.code) || "PENDING"
                    : scanSuccess
                      ? "AUTHENTICATED"
                      : "AWAITING"}
                </p>
              </div>
            </div>
          </div>

          {/* Notch Line separator */}
          <div className="relative my-4 flex items-center justify-between">
            <div className="absolute left-[-26px] w-5 h-5 bg-slate-950 rounded-full border border-slate-800" />
            <div className="w-full border-t border-slate-800 mx-2 relative flex justify-center items-center py-2">
              <span className="text-[9px] text-slate-500 font-mono tracking-widest uppercase">
                {isScanning
                  ? "/// ENCRYPTING SESSION ///"
                  : "SECURE CREDENTIAL PASS"}
              </span>
            </div>
            <div className="absolute right-[-26px] w-5 h-5 bg-slate-950 rounded-full border border-slate-800" />
          </div>

          {/* Barcode Hologram & Status */}
          <div className="space-y-3 font-mono relative z-10">
            <div className="flex justify-between text-[8px] text-slate-500">
              <span>MULTI-USER PORTAL</span>
              <span className="text-cyan-400">
                {mode === "register" ? "NEW ACCOUNT" : "VERIFIED LOGIN"}
              </span>
            </div>

            <div className="h-10 bg-slate-950 rounded-lg flex flex-col justify-end items-center p-1 border border-slate-800">
              <div className="w-full h-full opacity-65 bg-[repeating-linear-gradient(to_right,transparent,transparent_2px,#334155_2px,#334155_5px,#06b6d4_5px,#06b6d4_7px)]" />
              <p className="text-[7px] text-slate-500 tracking-widest mt-0.5">
                *POSTGRESQL-BACKED*
              </p>
            </div>

            <div className="flex justify-between items-center text-[8px] text-slate-500 pt-1">
              <span className="flex items-center gap-1.5">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    scanSuccess
                      ? "bg-emerald-400 shadow-[0_0_8px_#34d399]"
                      : isScanning
                        ? "bg-cyan-400 animate-ping"
                        : "bg-slate-500"
                  }`}
                />
                {scanSuccess
                  ? "ACCESS VERIFIED"
                  : isScanning
                    ? "PROCESSING"
                    : "STANDBY"}
              </span>
              <span>HTTPONLY + JWT</span>
            </div>
          </div>
        </motion.div>
      </div>
    </div>
  );
}
