import { Capacitor } from '@capacitor/core';
import AndroidExitModal from "./components/common/AndroidExitModal";
import SplashScreen from "./components/common/SplashScreen";
"use client"

import { useState, useEffect } from "react"
import { HashRouter as Router, Routes, Route, Navigate } from "react-router-dom"
import LoginPage from "./pages/LoginPage"
import AdminDashboard from "./pages/admin/Dashboard"
import AdminAssignTask from "./pages/admin/AssignTask"
import PerformanceDashboard from "./pages/admin/Performance"
import AttendanceReport from "./pages/admin/AttendanceReport"
import UserManagement from "./pages/admin/UserManagement"
// import AllTasks from "./pages/admin/AllTasks"
import DataPage from "./pages/admin/DataPage"
import AdminDataPage from "./pages/admin/admin-data-page"
import AccountDataPage from "./pages/delegation"
import "./index.css"
import QuickTask from "./pages/QuickTask"
import License from "./pages/License"
import TrainingVideo from "./pages/TrainingVideo"
import Calendar from "./pages/Calendar"
import SessionTimeout from "./components/SessionTimeout"
// Auth wrapper component to protect routes
const ProtectedRoute = ({ children, allowedRoles = [] }) => {
  const username = sessionStorage.getItem("username")
  const userRole = sessionStorage.getItem("role") || "user"

  // If no user is logged in, redirect to login
  if (!username) {
    return <Navigate to="/login" replace />
  }

  // If session expired during inactivity on Web, clear and redirect to login (for non-admin users only)
  if (!Capacitor.isNativePlatform() && userRole !== "admin") {
    const lastActivity = sessionStorage.getItem("lastActivity")
    const TIMEOUT_MS = 15 * 60 * 1000
    if (lastActivity && Date.now() - parseInt(lastActivity, 10) > TIMEOUT_MS) {
      sessionStorage.clear()
      localStorage.removeItem("username")
      localStorage.removeItem("role")
      localStorage.removeItem("email")
      localStorage.removeItem("department")
      localStorage.removeItem("isAdmin")
      sessionStorage.setItem("logoutReason", "timeout")
      return <Navigate to="/login?reason=timeout" replace />
    }
  }

  // If this is an admin-only route and user is not admin, redirect to tasks
  if (allowedRoles.length > 0 && !allowedRoles.includes(userRole)) {
    return <Navigate to="/dashboard/admin" replace />
  }

  return children
}

function App() {
  // Clear stale active session from localStorage on Web so browser close requires re-login; restore only on native APK
  useEffect(() => {
    if (Capacitor.isNativePlatform()) {
      const savedUser = localStorage.getItem("username");
      const savedRole = localStorage.getItem("role");
      if (savedUser && !sessionStorage.getItem("username")) {
        sessionStorage.setItem("username", savedUser);
        if (savedRole) sessionStorage.setItem("role", savedRole);
        if (localStorage.getItem("email")) sessionStorage.setItem("email", localStorage.getItem("email"));
        if (localStorage.getItem("department")) sessionStorage.setItem("department", localStorage.getItem("department"));
        if (localStorage.getItem("isAdmin")) sessionStorage.setItem("isAdmin", localStorage.getItem("isAdmin"));
      }
    } else {
      localStorage.removeItem("username");
      localStorage.removeItem("role");
      localStorage.removeItem("department");
      localStorage.removeItem("isAdmin");
      localStorage.removeItem("email");
    }
  }, []);

  const [showSplash, setShowSplash] = useState(() => Capacitor.isNativePlatform());
  
  // const [darkMode, setDarkMode] = useState(false)

  // useEffect(() => {
  //   // Check for user preference
  //   if (
  //     localStorage.theme === "dark" ||
  //     (!("theme" in localStorage) && window.matchMedia("(prefers-color-scheme: dark)").matches)
  //   ) {
  //     setDarkMode(true)
  //     document.documentElement.classList.add("dark")
  //   } else {
  //     setDarkMode(false)
  //     document.documentElement.classList.remove("dark")
  //   }
  // }, [])

  // const toggleDarkMode = () => {
  //   setDarkMode(!darkMode)
  //   if (darkMode) {
  //     document.documentElement.classList.remove("dark")
  //     localStorage.theme = "light"
  //   } else {
  //     document.documentElement.classList.add("dark")
  //     localStorage.theme = "dark"
  //   }
  // }

  
  if (showSplash) {
    return <SplashScreen onFinish={() => setShowSplash(false)} />;
  }
  
  return (
    <Router>
      {Capacitor.isNativePlatform() && <AndroidExitModal />}
      <SessionTimeout />
      <Routes>
        {/* Root redirect */}
        <Route path="/" element={<Navigate to="/dashboard/admin" replace />} />

        {/* Login route */}
        <Route path="/login" element={<LoginPage />} />

        {/* Dashboard redirect */}
        <Route path="/dashboard" element={<Navigate to="/dashboard/admin" replace />} />

        {/* Admin & User Dashboard route */}
        <Route
          path="/dashboard/admin"
          element={
            <ProtectedRoute>
              <AdminDashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/dashboard/performance"
          element={
            <ProtectedRoute allowedRoles={["admin"]}>
              <PerformanceDashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/dashboard/attendance-report"
          element={
            <ProtectedRoute allowedRoles={["admin"]}>
              <AttendanceReport />
            </ProtectedRoute>
          }
        />
        <Route
          path="/dashboard/users"
          element={
            <ProtectedRoute allowedRoles={["admin"]}>
              <UserManagement />
            </ProtectedRoute>
          }
        />
        <Route
          path="/dashboard/quick-task"
          element={
            <ProtectedRoute allowedRoles={["admin", "user"]}>
              <QuickTask />
            </ProtectedRoute>
          }
        />
        {/* Assign Task route - only for admin */}
        <Route
          path="/dashboard/assign-task"
          element={
            <ProtectedRoute allowedRoles={["admin", "user"]}>
              <AdminAssignTask />
            </ProtectedRoute>
          }
        />

        {/* Delegation route for user */}
        <Route
          path="/dashboard/delegation"
          element={
            <ProtectedRoute>
              <AccountDataPage />
            </ProtectedRoute>
          }
        />

        <Route
          path="/dashboard/calendar"
          element={
            <ProtectedRoute>
              <Calendar />
            </ProtectedRoute>
          }
        />

        {/* Data routes */}
        <Route
          path="/dashboard/data/:category"
          element={
            <ProtectedRoute>
              <DataPage />
            </ProtectedRoute>
          }
        />

        <Route
          path="/dashboard/license"
          element={
            <ProtectedRoute>
              <License />
            </ProtectedRoute>
          }
        />

        <Route
          path="/dashboard/traning-video"
          element={
            <ProtectedRoute>
              <TrainingVideo />
            </ProtectedRoute>
          }
        />

        {/* Specific route for Admin Data Page */}
        <Route
          path="/dashboard/data/admin"
          element={
            <ProtectedRoute allowedRoles={["admin"]}>
              <AdminDataPage />
            </ProtectedRoute>
          }
        />

        {/* Backward compatibility redirects */}
        <Route path="/admin/*" element={<Navigate to="/dashboard/admin" replace />} />
        <Route path="/admin/dashboard" element={<Navigate to="/dashboard/admin" replace />} />
        <Route parh="/admin/quick-task" element={<Navigate to="/dashboard/quick-task" replace />} />
        <Route path="/admin/assign-task" element={<Navigate to="/dashboard/assign-task" replace />} />
        <Route path="/admin/data/:category" element={<Navigate to="/dashboard/data/:category" replace />} />
        <Route path="/admin/calendar" element={<Navigate to="/dashboard/calendar" replace />} />
        <Route path="/admin/license" element={<Navigate to="/dashboard/license" replace />} />
        <Route path="/admin/traning-video" element={<Navigate to="/dashboard/traning-video" replace />} />
        <Route path="/user/*" element={<Navigate to="/dashboard/admin" replace />} />
      </Routes>
    </Router>
  )
}

export default App
