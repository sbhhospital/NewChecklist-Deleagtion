"use client";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router-dom";
import {
  CheckCircle2,
  Upload,
  X,
  Search,
  History,
  ArrowLeft,
  Edit,
  Filter,
} from "lucide-react";
import AdminLayout from "../components/layout/AdminLayout";
import EdpmsDashboardView from "./admin/EdpmsDashboardView";
import { fetchSheetData as fetchSheetDataUtil } from "../utils/sheetApi";

const CONFIG = {
  APPS_SCRIPT_URL:
    "https://script.google.com/macros/s/AKfycbwlEKO_SGplEReKLOdaCdpmztSXHDB_0oapI1dwiEY7qmuzvhScIvmXjB6_HLP8jFQL/exec",
  SPREADSHEET_ID: "1MvNdsblxNzREdV5kSgBo_78IusmQzilbar9pteufEz0",

  DRIVE_FOLDER_ID: "1aNvrucZButW0c4RwMBGDJiJ-wbOlpQIb",

  SOURCE_SHEET_NAME: "DELEGATION",
  TARGET_SHEET_NAME: "DELEGATION DONE",

  PAGE_CONFIG: {
    title: "DELEGATION Tasks",
    historyTitle: "DELEGATION Task History",
    description: "Showing all pending tasks",
    historyDescription:
      "Read-only view of completed tasks with submission history",
  },
};

// Fast in-memory cache for delegation data (3 minutes TTL, 0 serialization overhead)
let memoryDelegationCache = {
  data: null,
  timestamp: 0,
};

const getCachedData = (key) => {
  if (memoryDelegationCache.data && (Date.now() - memoryDelegationCache.timestamp < 180000)) {
    return memoryDelegationCache.data;
  }
  return null;
};

const setCachedData = (key, data) => {
  memoryDelegationCache = {
    data,
    timestamp: Date.now(),
  };
};

// Module-level pure date parser — avoids useCallback closure issues
// Handles gviz Date(year,month0,day) and Date(year,month0,day,h,m,s) formats
const parseGoogleSheetsDateStr = (dateStr) => {
  if (!dateStr) return "";
  const s = String(dateStr);
  // Already formatted DD/MM/YYYY
  if (/^\d{1,2}\/\d{1,2}\/\d{4}/.test(s)) return s.substring(0, 10);
  // gviz Date(...) format
  if (s.startsWith("Date(")) {
    const match = /Date\((\d+),(\d+),(\d+)/.exec(s);
    if (match) {
      const year = parseInt(match[1], 10);
      if (year > 2099 || year < 1970) return "";
      const month = parseInt(match[2], 10) + 1; // gviz month is 0-indexed
      const day = parseInt(match[3], 10);
      return `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}/${year}`;
    }
  }
  // Try native Date parse as fallback
  try {
    const d = new Date(s);
    if (!isNaN(d.getTime())) {
      const y = d.getFullYear();
      if (y > 2099 || y < 1970) return "";
      return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${y}`;
    }
  } catch (_) { }
  return s;
};

const parseDateFromDDMMYYYY = (dateStr) => {
  if (!dateStr) return null;
  if (dateStr instanceof Date) return isNaN(dateStr.getTime()) ? null : dateStr;
  const s = String(dateStr).trim();
  const parts = s.split("/");
  if (parts.length === 3) {
    const d = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10) - 1;
    const y = parseInt(parts[2], 10);
    if (!isNaN(d) && !isNaN(m) && !isNaN(y)) {
      return new Date(y, m, d);
    }
  }
  return null;
};

const toInputDateFormat = (dateStr) => {
  if (!dateStr) return "";
  const s = String(dateStr).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (s.includes("/")) {
    const parts = s.split("/");
    if (parts.length === 3) {
      const [day, month, year] = parts;
      const cleanYear = year.length === 4 ? year : (year.length === 2 ? `20${year}` : year);
      return `${cleanYear}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
    }
  }
  return "";
};

const parseDateValue = (cell) => {
  if (!cell) return null;
  const val = cell.v;
  if (!val) return null;

  const valStr = String(val);
  if (valStr.startsWith("Date(")) {
    const match = /Date\((\d+),(\d+),(\d+)(?:,(\d+),(\d+),(\d+))?\)/.exec(valStr);
    if (match) {
      return new Date(parseInt(match[1], 10), parseInt(match[2], 10), parseInt(match[3], 10));
    }
  }

  const fmt = cell.f || valStr;
  const parts = fmt.split("/");
  if (parts.length === 3) {
    return new Date(parseInt(parts[2], 10), parseInt(parts[1], 10) - 1, parseInt(parts[0], 10));
  }
  return null;
};

// Clears delegation cache
const clearDelegationCache = (sheetName) => {
  memoryDelegationCache = { data: null, timestamp: 0 };
};

const formatDateToDDMMYYYY = (date) => {
  if (!date) return "";
  if (typeof date === "string") return parseGoogleSheetsDateStr(date);
  if (!(date instanceof Date) || isNaN(date.getTime())) return "";
  const day = String(date.getDate()).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const year = date.getFullYear();
  return `${day}/${month}/${year}`;
};

const formatDateForDisplay = (dateStr) => {
  if (!dateStr) return "—";
  return parseGoogleSheetsDateStr(dateStr) || "—";
};

const isEmpty = (value) => {
  return (
    value === null ||
    value === undefined ||
    (typeof value === "string" && value.trim() === "")
  );
};

function useDebounce(value, delay) {
  const [debouncedValue, setDebouncedValue] = useState(value);

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedValue(value);
    }, delay);

    return () => {
      clearTimeout(handler);
    };
  }, [value, delay]);

  return debouncedValue;
}

function DelegationDataPage() {
  const location = useLocation();
  const [accountData, setAccountData] = useState([]);
  const [unfilteredDelegationData, setUnfilteredDelegationData] = useState([]);
  const [allDelegationData, setAllDelegationDataState] = useState([]);
  const [selectedItems, setSelectedItems] = useState(new Set());
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [successMessage, setSuccessMessage] = useState("");
  const [additionalData, setAdditionalData] = useState({});
  const [searchTerm, setSearchTerm] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [remarksData, setRemarksData] = useState({});
  const [inactiveUsers, setInactiveUsers] = useState(new Set());
  const [activeUsers, setActiveUsers] = useState([]);

  const [funnyMsg, setFunnyMsg] = useState("🏥 Updating SBH Group of Hospitals analytics...")
  useEffect(() => {
    if (!loading) return
    const messages = [
      "🏥 Updating SBH Group of Hospitals analytics...",
      "💼 Assembling the management team for synergy...",
      "☕ NM is approving the latest entries... please hold!",
      "📊 Polishing employee scorecards for the monthly review...",
      "📁 Finding files that were definitely archived correctly...",
      "📧 Drafting emails that could have been quick meetings...",
      "✨ Boosting team performance metrics by 200%...",
      "🍪 Stealing biscuits from the office breakroom..."
    ]
    let idx = 0;
    const timer = setInterval(() => {
      idx = (idx + 1) % messages.length
      setFunnyMsg(messages[idx])
    }, 2500)
    return () => clearInterval(timer)
  }, [loading])
  const [historyData, setHistoryData] = useState([]);
  const [showHistory, setShowHistory] = useState(false);
  const [statusData, setStatusData] = useState({});
  const [nextTargetDate, setNextTargetDate] = useState({});
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [userRole, setUserRole] = useState(() => (sessionStorage.getItem("role") || "").toLowerCase().trim());
  const [username, setUsername] = useState(() => (sessionStorage.getItem("username") || "").trim());
  const [nameFilter, setNameFilter] = useState("");
  const [staffSearchText, setStaffSearchText] = useState("");
  const [showSuggestions, setShowSuggestions] = useState(false);
  const employeeRef = useRef(null);

  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (employeeRef.current && !employeeRef.current.contains(e.target)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("touchstart", handleOutsideClick);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("touchstart", handleOutsideClick);
    };
  }, []);
  const [dateFilter, setDateFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [showFilters, setShowFilters] = useState(false); // NEW: Filter toggle state
  const [dateRange, setDateRange] = useState({
    start: "",
    end: "",
  });

  const [selectedHistoryItems, setSelectedHistoryItems] = useState([]);
  const [markingAsDone, setMarkingAsDone] = useState(false);
  const [confirmationModal, setConfirmationModal] = useState({
    isOpen: false,
    itemCount: 0,
  });
  const [delegationData, setDelegationData] = useState([]);

  const statusCounts = useMemo(() => {
    const counts = {
      "All Status": 0,
      Done: 0,
      Pending: 0,
      Planned: 0,
      "Verify Pending": 0,
    };
    if (!accountData || accountData.length === 0) return counts;

    let filteredData = accountData;
    if (nameFilter) {
      filteredData = accountData.filter(
        (item) => (item["col4"] || "").toLowerCase().trim() === nameFilter.toLowerCase().trim()
      );
    }

    filteredData.forEach((item) => {
      if (userRole !== "admin" && (item["col4"] || "").toLowerCase().trim() !== (username || "").toLowerCase().trim()) return;

      const status = item["col20"];
      if (status && counts.hasOwnProperty(status)) {
        counts[status]++;
      }
    });
    counts["All Status"] = filteredData.length;
    return counts;
  }, [accountData, userRole, username, nameFilter]);

  const [holidayDates, setHolidayDates] = useState(new Set());

  // Pagination states for high performance (smooth rendering with 0 freeze)
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [currentHistoryPage, setCurrentHistoryPage] = useState(1);

  const [editingRemarks, setEditingRemarks] = useState({});
  const [showSelectAllWarning, setShowSelectAllWarning] = useState(false);
  const [extensionModal, setExtensionModal] = useState({ isOpen: false, task: null, historyEntries: [] });
  const [tempRemarks, setTempRemarks] = useState({});

  const debouncedSearchTerm = useDebounce(searchTerm, 300);



  const calculateBusinessDelayDays = useCallback((effectiveDeadline, actualOrTodayDate, holidayTsList) => {
    if (!effectiveDeadline || !actualOrTodayDate) return 0;
    const start = new Date(effectiveDeadline);
    start.setHours(0, 0, 0, 0);
    const end = new Date(actualOrTodayDate);
    end.setHours(0, 0, 0, 0);

    const startTime = start.getTime();
    const endTime = end.getTime();
    if (isNaN(startTime) || isNaN(endTime) || endTime <= startTime) return 0;

    const oneDay = 86400000;
    const totalDays = Math.round((endTime - startTime) / oneDay);
    if (totalDays <= 0) return 0;

    // Full weeks count
    const fullWeeks = Math.floor(totalDays / 7);
    let sundays = fullWeeks;
    const remainder = totalDays % 7;
    const startDayOfWeek = start.getDay(); // 0 is Sunday
    for (let i = 1; i <= remainder; i++) {
      if ((startDayOfWeek + i) % 7 === 0) {
        sundays++;
      }
    }

    let delay = totalDays - sundays;

    // Subtract holidays that fall strictly within (start, end]
    if (holidayTsList && holidayTsList.length > 0) {
      for (let i = 0; i < holidayTsList.length; i++) {
        const hTime = holidayTsList[i];
        if (hTime > startTime && hTime <= endTime) {
          delay = Math.max(0, delay - 1);
        }
      }
    }

    return Math.max(0, delay);
  }, []);

  const isTaskDisabled = useCallback((status, userRole) => {
    if (userRole === "admin") {
      return status === "Done";
    } else {
      return status === "Done" || status === "Verify Pending";
    }
  }, []);

  const getGoogleDriveThumbnailUrl = (url) => {
    if (!url || typeof url !== "string") return url;

    let fileId = "";
    const ucExportMatch = url.match(/export=view&id=([^&]+)/);
    const directMatch = url.match(/drive\.google\.com\/file\/d\/([^/]+)/);
    const openMatch = url.match(/open\?id=([^&]+)/);
    const anyIdMatch = url.match(/id=([^&]+)/);

    if (ucExportMatch) fileId = ucExportMatch[1];
    else if (directMatch) fileId = directMatch[1];
    else if (openMatch) fileId = openMatch[1];
    else if (anyIdMatch) fileId = anyIdMatch[1];

    if (fileId) {
      return `https://drive.google.com/thumbnail?id=${fileId}&sz=w600`;
    }
    return url;
  };

  const createGoogleSheetsDate = useCallback((date) => {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
  }, []);

  const formatDateForGoogleSheets = useCallback((date) => {
    const day = date.getDate().toString().padStart(2, "0");
    const month = (date.getMonth() + 1).toString().padStart(2, "0");
    const year = date.getFullYear();

    return {
      formatted: `${day}/${month}/${year}`,
      dateObject: new Date(year, date.getMonth(), date.getDate()),
      iso: date.toISOString().split("T")[0],
      googleSheetsValue: `=DATE(${year},${month},${day})`,
    };
  }, []);

  const convertToGoogleSheetsDate = useCallback(
    (dateString) => {
      if (!dateString || typeof dateString !== "string") return "";

      if (dateString.includes("/")) {
        const [day, month, year] = dateString.split("/");
        const date = new Date(year, month - 1, day);
        if (!isNaN(date.getTime())) {
          return formatDateForGoogleSheets(date);
        }
      }

      if (dateString.includes("-")) {
        const [year, month, day] = dateString.split("-");
        const date = new Date(year, month - 1, day);
        if (!isNaN(date.getTime())) {
          return formatDateForGoogleSheets(date);
        }
      }

      return {
        formatted: dateString,
        dateObject: null,
        iso: "",
        googleSheetsValue: dateString,
      };
    },
    [formatDateForGoogleSheets]
  );





  useEffect(() => {
    const role = (sessionStorage.getItem("role") || "").toLowerCase().trim();
    const user = (sessionStorage.getItem("username") || "").trim();
    setUserRole(role);
    setUsername(user);
  }, []);



  // Pre-calculate holiday timestamps once (O(1) lookups during scoring, 0 date allocations)
  const holidayTimestamps = useMemo(() => {
    const list = [];
    if (!holidayDates || holidayDates.size === 0) return list;
    holidayDates.forEach((hDateStr) => {
      const hDate = parseDateFromDDMMYYYY(hDateStr);
      if (hDate && !isNaN(hDate.getTime())) {
        hDate.setHours(0, 0, 0, 0);
        if (hDate.getDay() !== 0) { // Non-Sunday holidays
          list.push(hDate.getTime());
        }
      }
    });
    return list;
  }, [holidayDates]);

  const historyMapByTaskId = useMemo(() => {
    const map = new Map();
    if (!historyData || !Array.isArray(historyData)) return map;

    for (let i = 0; i < historyData.length; i++) {
      const h = historyData[i];
      if (!h) continue;
      const tId = String(h["col1"] !== undefined && h["col1"] !== null ? h["col1"] : "").trim();
      if (!tId) continue;

      let record = map.get(tId);
      if (!record) {
        record = { entries: [], extensionCount: 0 };
        map.set(tId, record);
      }
      record.entries.push(h);
      const action = String(h["col2"] || "").toLowerCase().trim();
      if (action.includes("extend")) {
        record.extensionCount++;
      }
    }
    return map;
  }, [historyData]);

  const delegationTasksMap = useMemo(() => {
    const map = new Map();
    if (!unfilteredDelegationData || !Array.isArray(unfilteredDelegationData)) return map;
    for (let i = 0; i < unfilteredDelegationData.length; i++) {
      const item = unfilteredDelegationData[i];
      if (item && item["col1"] !== undefined && item["col1"] !== null) {
        map.set(String(item["col1"]).trim(), item);
      }
    }
    return map;
  }, [unfilteredDelegationData]);

  const calculateTaskScore = useCallback((task) => {
    if (!task) {
      return { score: 0, baseScore: 3, completionReward: 0, penalty: 0, extensionCount: 0, delayDays: 0, extensionPenalty: 0, delayPenalty: 0, mainScorePenalty: 0 };
    }
    const taskId = String(task["col1"] !== undefined && task["col1"] !== null ? task["col1"] : "").trim();

    // Count extensions from history (O(1) Map lookup - 0 expensive loops)
    let extensionCount = 0;
    const histRecord = historyMapByTaskId.get(taskId);
    if (histRecord) {
      extensionCount = histRecord.extensionCount;
    }
    // Also check if task itself in sheet reflects an extension (Planned Date != Start Date or Status is Extend date or Col Q Update Date is set)
    const isExtendedInSheet = (task["col16"] && String(task["col16"]).trim() !== "") ||
      (task["col10"] && task["col6"] && String(task["col10"]).trim() !== String(task["col6"]).trim()) ||
      (task["col13"] && String(task["col13"]).toLowerCase().includes("extend"));
    if (isExtendedInSheet && extensionCount === 0) {
      extensionCount = 1;
    }

    // Calculate delay penalty
    let delayDays = 0;
    const deadlineStr = task["col16"] || task["col10"] || task["col6"] || "";
    const deadlineDate = parseDateFromDDMMYYYY(deadlineStr);

    const isDone = task["col20"] === "Done";
    const isVerifyPending = task["col20"] === "Verify Pending";
    const actualStr = task["col11"] || "";
    const actualDate = parseDateFromDDMMYYYY(actualStr);

    const cutoffDate = new Date(2026, 7, 1); // August 1, 2026
    cutoffDate.setHours(0, 0, 0, 0);

    if (deadlineDate) {
      let effectiveDeadline = new Date(deadlineDate);
      if (effectiveDeadline < cutoffDate) {
        effectiveDeadline = new Date(cutoffDate);
        extensionCount = 0; // Do not count extensions for past checklists
        delayDays = 0; // Past tasks have no delays
      } else {
        if (isDone || isVerifyPending) {
          if (actualDate && actualDate > effectiveDeadline) {
            delayDays = calculateBusinessDelayDays(effectiveDeadline, actualDate, holidayTimestamps);
          } else if (actualDate && actualDate <= effectiveDeadline) {
            delayDays = 0;
          } else {
            const col12Val = parseInt(task["col12"], 10);
            if (!isNaN(col12Val) && col12Val > 0) {
              if (deadlineDate >= cutoffDate) {
                delayDays = col12Val;
              }
            }
          }
        } else {
          const today = new Date();
          today.setHours(0, 0, 0, 0);
          if (today > effectiveDeadline) {
            delayDays = calculateBusinessDelayDays(effectiveDeadline, today, holidayTimestamps);
          }
        }
      }
    }

    // Use Task Value from column V (index 21) if available, fallback to 3 points
    let taskWeight = parseInt(task["col21"], 10);
    if (isNaN(taskWeight) || ![3, 5, 10].includes(taskWeight)) {
      taskWeight = 3; // Default to 3 points if missing or invalid
    }

    // Calculate extension and delay penalties based on task value
    let extensionPenalty = 0;
    let delayPenaltyOnTask = 0;
    let mainScorePenalty = 0;

    if (taskWeight === 3) {
      if (extensionCount === 1) extensionPenalty = 1;
      else if (extensionCount >= 2) extensionPenalty = 3;
      if (extensionCount > 2) mainScorePenalty += (extensionCount - 2) * 3;

      if (delayDays === 1) delayPenaltyOnTask = 1;
      else if (delayDays === 2) delayPenaltyOnTask = 3;
      else if (delayDays >= 3) delayPenaltyOnTask = 3;
      if (delayDays > 2) mainScorePenalty += (delayDays - 2) * 3;
    } else if (taskWeight === 5) {
      if (extensionCount === 1) extensionPenalty = 2;
      else if (extensionCount >= 2) extensionPenalty = 5;
      if (extensionCount > 2) mainScorePenalty += (extensionCount - 2) * 5;

      if (delayDays === 1) delayPenaltyOnTask = 1;
      else if (delayDays === 2) delayPenaltyOnTask = 3;
      else if (delayDays >= 3) delayPenaltyOnTask = 5;
      if (delayDays > 3) mainScorePenalty += (delayDays - 3) * 5;
    } else if (taskWeight >= 10) {
      if (extensionCount === 1) extensionPenalty = 2;
      else if (extensionCount === 2) extensionPenalty = 5;
      else if (extensionCount >= 3) extensionPenalty = 10;
      if (extensionCount > 3) mainScorePenalty += (extensionCount - 3) * 10;

      if (delayDays === 1) delayPenaltyOnTask = 2;
      else if (delayDays === 2) delayPenaltyOnTask = 5;
      else if (delayDays >= 3) delayPenaltyOnTask = 10;
      if (delayDays > 3) mainScorePenalty += (delayDays - 3) * 10;
    }

    if (deadlineDate && deadlineDate < cutoffDate) {
      extensionPenalty = 0;
      if (taskWeight === 3 && extensionCount > 2) mainScorePenalty -= (extensionCount - 2) * 3;
      else if (taskWeight === 5 && extensionCount > 2) mainScorePenalty -= (extensionCount - 2) * 5;
      else if (taskWeight === 10 && extensionCount > 3) mainScorePenalty -= (extensionCount - 3) * 10;
    }

    // Task Reward is added to score only if completed
    let taskReward = 0;
    if (isDone || isVerifyPending) {
      taskReward = Math.max(0, taskWeight - extensionPenalty - delayPenaltyOnTask);
    }

    return {
      score: taskReward,
      baseScore: taskWeight,
      completionReward: taskReward,
      penalty: extensionPenalty + delayPenaltyOnTask,
      extensionCount,
      delayDays,
      extensionPenalty,
      delayPenalty: delayPenaltyOnTask,
      mainScorePenalty
    };
  }, [holidayTimestamps, calculateBusinessDelayDays, historyMapByTaskId]);

  const scoringSummary = useMemo(() => {
    let tasksToScore = unfilteredDelegationData;
    if (nameFilter) {
      tasksToScore = unfilteredDelegationData.filter(
        (t) => t["col4"] && t["col4"].toLowerCase() === nameFilter.toLowerCase()
      );
    } else if (userRole !== "admin") {
      tasksToScore = unfilteredDelegationData.filter(
        (t) => t["col4"] && t["col4"].toLowerCase() === username.toLowerCase()
      );
    }

    if (tasksToScore.length === 0) {
      return {
        avgScore: 100,
        avgPenalty: 0,
        totalPenaltyPoints: 0,
        totalTasks: 0,
        completedTasks: 0,
        extendedTasks: 0,
        lateTasks: 0
      };
    }

    let totalTaskRewards = 0;
    let totalMainScorePenalties = 0;
    let thisMonthPenaltySum = 0;
    let completedCount = 0;
    let extendedCount = 0;
    let lateCount = 0;

    const currentMonthDate = new Date();
    const currentMonth = currentMonthDate.getMonth();
    const currentYear = currentMonthDate.getFullYear();

    tasksToScore.forEach((task) => {
      const scoreDetails = calculateTaskScore(task, historyData);

      const taskStartDate = task["col6"];
      if (taskStartDate) {
        const taskDateObj = parseDateFromDDMMYYYY(taskStartDate);
        if (taskDateObj && taskDateObj.getMonth() === currentMonth && taskDateObj.getFullYear() === currentYear) {
          thisMonthPenaltySum += scoreDetails.mainScorePenalty || 0;
        }
      }

      const isCompleted = task["col20"] === "Done" || task["col20"] === "Verify Pending";

      if (isCompleted) {
        completedCount++;
      }

      if (task["col20"] === "Done") {
        totalTaskRewards += (scoreDetails.score || 0);
      }

      totalMainScorePenalties += (scoreDetails.mainScorePenalty || 0);

      if (scoreDetails.extensionCount > 0) {
        extendedCount++;
      }
      if (scoreDetails.delayDays > 0) {
        lateCount++;
      }
    });

    const netPenalty = Math.max(0, totalMainScorePenalties - totalTaskRewards);
    const finalScore = Math.max(0, 100 - netPenalty);

    return {
      avgScore: Math.round(finalScore),
      avgPenalty: totalMainScorePenalties,
      totalPenaltyPoints: totalMainScorePenalties,
      thisMonthPenaltyPoints: thisMonthPenaltySum,
      totalTasks: tasksToScore.length,
      completedTasks: completedCount,
      extendedTasks: extendedCount,
      lateTasks: lateCount
    };
  }, [unfilteredDelegationData, nameFilter, userRole, username, calculateTaskScore, historyData]);

  const sortDateWise = useCallback(
    (a, b) => {
      const dateStrA = a["col6"] || "";
      const dateStrB = b["col6"] || "";
      const dateA = parseDateFromDDMMYYYY(dateStrA);
      const dateB = parseDateFromDDMMYYYY(dateStrB);

      const statusA = a["col20"] || "";
      const statusB = b["col20"] || "";

      const isPendingA = statusA === "Pending";
      const isPendingB = statusB === "Pending";

      if (isPendingA && !isPendingB) return -1; // A (pending) comes first
      if (!isPendingA && isPendingB) return 1;  // B (pending) comes first
      if (!dateA && !dateB) return 0;
      if (!dateA) return 1;
      if (!dateB) return -1;

      return dateB.getTime() - dateA.getTime();
    },
    []
  );

  const resetFilters = useCallback(() => {
    setSearchTerm("");
    setStartDate("");
    setEndDate("");
  }, []);

  const getRowColor = useCallback((colorCode) => {
    if (!colorCode) return "bg-white";

    const code = colorCode.toString().toLowerCase();
    switch (code) {
      case "red":
        return "bg-red-50 border-l-4 border-red-400";
      case "yellow":
        return "bg-yellow-50 border-l-4 border-yellow-400";
      case "green":
        return "bg-green-50 border-l-4 border-green-400";
      case "blue":
        return "bg-blue-50 border-l-4 border-blue-400";
      default:
        return "bg-white";
    }
  }, []);

  const isItemAdminDone = useCallback(
    (historyItem) => {
      const adminDoneValue = historyItem["col15"];
      return (
        !isEmpty(adminDoneValue) &&
        (adminDoneValue.toString().trim() === "Done" ||
          adminDoneValue.toString().toLowerCase().includes("done"))
      );
    },
    []
  );

  const getSubmissionStatus = useCallback(
    (taskId) => {
      if (!taskId)
        return {
          status: "—",
          color: "bg-gray-100",
          textColor: "text-gray-800",
        };

      const delegationItem = delegationTasksMap.get(String(taskId).trim());
      if (!delegationItem)
        return {
          status: "—",
          color: "bg-gray-100",
          textColor: "text-gray-800",
        };

      const actualValue = delegationItem["col11"]; // Column L (Actual)
      const delayValue = delegationItem["col12"]; // Column M (Delay)
      const leaveValue = delegationItem["col16"]; // Column Q (Leave Status)

      if (leaveValue && leaveValue.toString().trim() === "Leave") {
        return {
          status: "Leave",
          color: "bg-orange-100",
          textColor: "text-orange-800 font-bold",
        };
      }

      const isActualNotNull = !isEmpty(actualValue);
      const isDelayNotNull = !isEmpty(delayValue);

      if (isActualNotNull && isDelayNotNull) {
        return {
          status: "Late Submitted",
          color: "bg-red-100",
          textColor: "text-red-800",
        };
      } else if (isActualNotNull && isEmpty(delayValue)) {
        return {
          status: "On time",
          color: "bg-green-100",
          textColor: "text-green-800",
        };
      }

      return { status: "—", color: "bg-gray-100", textColor: "text-gray-800" };
    },
    [delegationTasksMap]
  );

  const LoadingBuffer = () => (
    <div className="absolute top-full left-0 right-0 bg-blue-50 border-t border-blue-200 z-10">
      <div className="flex items-center justify-center py-2">
        <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-blue-500 mr-2"></div>
        <span className="text-blue-600 text-sm">Loading data...</span>
      </div>
    </div>
  );


  const filteredAccountData = useMemo(() => {
    const filtered = debouncedSearchTerm
      ? accountData.filter(
        (account) =>
          Object.values(account).some(
            (value) =>
              value &&
              value
                .toString()
                .toLowerCase()
                .includes(debouncedSearchTerm.toLowerCase())
          ) ||
          (account["col20"] &&
            account["col20"]
              .toString()
              .toLowerCase()
              .includes(debouncedSearchTerm.toLowerCase()))
      )
      : accountData;

    return filtered
      .filter((account) => {
        if (nameFilter && account["col4"].toLowerCase() !== nameFilter.toLowerCase()) {
          return false;
        }
        if (dateRange.start || dateRange.end) {
          const taskDate = parseDateFromDDMMYYYY(
            formatDateForDisplay(account["col6"])
          );
          if (!taskDate) return false;

          if (dateRange.start) {
            const startDate = new Date(dateRange.start);
            startDate.setHours(0, 0, 0, 0);
            if (taskDate < startDate) return false;
          }

          if (dateRange.end) {
            const endDate = new Date(dateRange.end);
            endDate.setHours(23, 59, 59, 999);
            if (taskDate > endDate) return false;
          }
        }

        if (
          statusFilter &&
          statusFilter !== "All Status" &&
          account["col20"] !== statusFilter
        ) {
          return false;
        }

        return true;
      })
      .sort(sortDateWise);
  }, [
    accountData,
    debouncedSearchTerm,
    nameFilter,
    dateRange,
    statusFilter,
    sortDateWise,
  ]);

  const uniqueNames = useMemo(() => {
    if (userRole !== "admin") {
      return [username];
    }
    return [...new Set(activeUsers)].sort((a, b) => a.localeCompare(b));
  }, [activeUsers, userRole, username]);



  const uniqueDates = useMemo(() => {
    const dates = new Set();
    accountData.forEach((item) => {
      if (item["col6"]) dates.add(formatDateForDisplay(item["col6"]));
    });
    return Array.from(dates).sort((a, b) => {
      const dateA = parseDateFromDDMMYYYY(a);
      const dateB = parseDateFromDDMMYYYY(b);
      if (!dateA && !dateB) return 0;
      if (!dateA) return 1;
      if (!dateB) return -1;
      return dateA.getTime() - dateB.getTime();
    });
  }, [accountData]);

  // Updated filteredHistoryData useMemo with name filter
  const filteredHistoryData = useMemo(() => {
    return historyData
      .filter((item) => {
        // User filter: For non-admin users, check column H (col7) matches username
        const userMatch =
          userRole === "admin" ||
          (item["col7"] &&
            item["col7"].toLowerCase() === username.toLowerCase());

        if (!userMatch) return false;

        // Name filter - apply if a name is selected (check column H - col7)
        if (nameFilter && item["col7"].toLowerCase() !== nameFilter.toLowerCase()) {
          return false;
        }
        const matchesSearch = debouncedSearchTerm
          ? Object.values(item).some(
            (value) =>
              value &&
              value
                .toString()
                .toLowerCase()
                .includes(debouncedSearchTerm.toLowerCase())
          )
          : true;

        let matchesDateRange = true;
        if (startDate || endDate) {
          const itemDate = parseDateFromDDMMYYYY(item["col0"]);
          if (!itemDate) return false;

          if (startDate) {
            const startDateObj = new Date(startDate);
            startDateObj.setHours(0, 0, 0, 0);
            if (itemDate < startDateObj) matchesDateRange = false;
          }

          if (endDate) {
            const endDateObj = new Date(endDate);
            endDateObj.setHours(23, 59, 59, 999);
            if (itemDate > endDateObj) matchesDateRange = false;
          }
        }

        return matchesSearch && matchesDateRange;
      })
      .sort((a, b) => {
        const dateStrA = a["col0"] || "";
        const dateStrB = b["col0"] || "";
        const dateA = parseDateFromDDMMYYYY(dateStrA);
        const dateB = parseDateFromDDMMYYYY(dateStrB);
        if (!dateA && !dateB) return 0;
        if (!dateA) return 1;
        if (!dateB) return -1;
        return dateB.getTime() - dateA.getTime();
      });
  }, [
    historyData,
    debouncedSearchTerm,
    startDate,
    endDate,
    userRole,
    username,
    nameFilter,
  ]); // Added nameFilter dependency

  // Reset pagination on filter changes
  useEffect(() => {
    setCurrentPage(1);
  }, [debouncedSearchTerm, nameFilter, dateRange, statusFilter]);

  useEffect(() => {
    setCurrentHistoryPage(1);
  }, [debouncedSearchTerm, nameFilter, startDate, endDate, showHistory]);

  const totalPages = Math.max(1, Math.ceil(filteredAccountData.length / pageSize));
  const paginatedAccountData = useMemo(() => {
    if (pageSize >= 9999) return filteredAccountData;
    const startIndex = (currentPage - 1) * pageSize;
    return filteredAccountData.slice(startIndex, startIndex + pageSize);
  }, [filteredAccountData, currentPage, pageSize]);

  const totalHistoryPages = Math.max(1, Math.ceil(filteredHistoryData.length / pageSize));
  const paginatedHistoryData = useMemo(() => {
    if (pageSize >= 9999) return filteredHistoryData;
    const startIndex = (currentHistoryPage - 1) * pageSize;
    return filteredHistoryData.slice(startIndex, startIndex + pageSize);
  }, [filteredHistoryData, currentHistoryPage, pageSize]);
  // Optimized data fetching with parallel requests
  const processFetchedData = (data, processedHistoryData, rawDelegationList, fetchedAllDelegationData) => {
    setHistoryData(processedHistoryData || []);
    setUnfilteredDelegationData(rawDelegationList || []);
    setAllDelegationDataState(fetchedAllDelegationData || []);
    setAccountData(fetchedAllDelegationData || []);
    setDelegationData(fetchedAllDelegationData || []);
  };

  const fetchSheetData = useCallback(async (signal, silent = false) => {
    const cacheKey = `delegation_sheet_cache_${CONFIG.SOURCE_SHEET_NAME}`;
    const cached = getCachedData(cacheKey);
    let isCacheUsed = false;
    if (cached && cached.allDelegationData && cached.processedHistoryData && !silent) {
      processFetchedData(null, cached.processedHistoryData, cached.rawDelegationList, cached.allDelegationData);
      setLoading(false);
      isCacheUsed = true;
    }

    try {
      if (!isCacheUsed && !silent) {
        setLoading(true);
      }
      setError(null);

      // Parallel fetch all 5 sheets at once with automatic proxy fallback for Restricted sheet
      const [mainJson, historyJson, masterJson, leavesJson, holidaysJson] = await Promise.all([
        fetchSheetDataUtil(CONFIG.SOURCE_SHEET_NAME, {
          spreadsheetId: CONFIG.SPREADSHEET_ID,
          scriptUrl: CONFIG.APPS_SCRIPT_URL
        }),
        fetchSheetDataUtil(CONFIG.TARGET_SHEET_NAME, {
          spreadsheetId: CONFIG.SPREADSHEET_ID,
          scriptUrl: CONFIG.APPS_SCRIPT_URL
        }).catch(() => null),
        fetchSheetDataUtil("Whatsapp", {
          spreadsheetId: CONFIG.SPREADSHEET_ID,
          scriptUrl: CONFIG.APPS_SCRIPT_URL
        }).catch(() => null),
        fetchSheetDataUtil("Leaves", {
          spreadsheetId: CONFIG.SPREADSHEET_ID,
          scriptUrl: CONFIG.APPS_SCRIPT_URL
        }).catch(() => null),
        fetchSheetDataUtil("Holidays", {
          spreadsheetId: CONFIG.SPREADSHEET_ID,
          scriptUrl: CONFIG.APPS_SCRIPT_URL
        }).catch(() => null),
      ]);

      if (!mainJson || !mainJson.table) {
        throw new Error(`Failed to fetch data for ${CONFIG.SOURCE_SHEET_NAME}`);
      }

      // Process Whatsapp sheet to get active and inactive users
      const inactiveUsers = new Set();
      const activeUsersList = [];
      const activeUsersLowerSet = new Set();
      if (masterJson && masterJson.table && masterJson.table.rows) {
        try {
          masterJson.table.rows.slice(1).forEach(row => {
            const username = row.c && row.c[2] && row.c[2].v ? row.c[2].v.toString().trim() : "";
            const role = row.c && row.c[4] && row.c[4].v ? row.c[4].v.toString().trim().toLowerCase() : "";
            if (username) {
              const usernameLower = username.toLowerCase();
              if (role === "inactive" || role === "in active") {
                inactiveUsers.add(usernameLower);
              } else {
                activeUsersList.push(username);
                activeUsersLowerSet.add(usernameLower);
              }
            }
          });
        } catch (e) {
          console.error("Error parsing Whatsapp sheet for inactive users:", e);
        }
      }
      setInactiveUsers(inactiveUsers);
      setActiveUsers(activeUsersList);

      // Process main data
      const data = mainJson;

      // Process history data if available
      let processedHistoryData = [];
      if (historyJson && historyJson.table && historyJson.table.rows) {
        try {
          processedHistoryData = historyJson.table.rows
            .map((row, rowIndex) => {
              if (rowIndex === 0) return null;

              const rowData = {
                _id: Math.random().toString(36).substring(2, 15),
                _rowIndex: rowIndex + 1,
              };

              const rowValues = row.c
                ? row.c.map((cell) =>
                  cell ? (cell.f || (cell.v !== undefined && cell.v !== null ? cell.v : "")) : ""
                )
                : [];

              const assignedTo = rowValues[7] ? String(rowValues[7]).trim().toLowerCase() : "";
              if (activeUsersLowerSet.size > 0 && assignedTo && !activeUsersLowerSet.has(assignedTo)) return null;

              // Map all columns — use module-level parser to avoid closure issues
              for (let i = 0; i < 16; i++) {
                if (i === 0 || i === 6 || i === 10) {
                  rowData[`col${i}`] = rowValues[i]
                    ? parseGoogleSheetsDateStr(String(rowValues[i]))
                    : "";
                } else {
                  rowData[`col${i}`] = rowValues[i] || "";
                }
              }

              return rowData;
            })
            .filter((row) => row !== null);
        } catch (historyError) {
          console.error("Error processing history data:", historyError);
        }
      }

      // console.log("processedHistoryData", processedHistoryData);

      setHistoryData(processedHistoryData);

      // Process Leaves list from Leaves sheet
      const leavesList = [];
      if (leavesJson && leavesJson.table && leavesJson.table.rows) {
        try {
          leavesJson.table.rows.forEach((r) => {
            if (r.c) {
              const uName = r.c[1] && r.c[1].v ? String(r.c[1].v).trim().toLowerCase() : "";
              const startDateObj = parseDateValue(r.c[2]);
              const endDateObj = parseDateValue(r.c[3]);
              const targetSheet = r.c[4] && r.c[4].v ? String(r.c[4].v).trim() : "both";

              if (uName && startDateObj && endDateObj) {
                leavesList.push({ username: uName, startDateObj, endDateObj, targetSheet });
              }
            }
          });
        } catch (e) {
          console.error("Failed to parse leaves data", e);
        }
      }

      // Process Holidays sheet
      const holidayDates = new Set();
      if (holidaysJson && holidaysJson.table && holidaysJson.table.rows) {
        try {
          holidaysJson.table.rows.slice(1).forEach(row => {
            const parsedHolidayD = parseDateValue(row.c && row.c[0]);
            const formattedHolidayD = parsedHolidayD ? formatDateToDDMMYYYY(parsedHolidayD) : (row.c && row.c[0] ? String(row.c[0].v || "").trim() : "");
            if (formattedHolidayD) {
              holidayDates.add(formattedHolidayD);
            }
          });
        } catch (hErr) {
          console.warn("Failed to parse holidays in delegation.jsx", hErr);
        }
      }
      setHolidayDates(holidayDates);

      // Process main delegation data - ADD USER FILTERING LOGIC
      const allDelegationData = [];
      const rawDelegationList = [];

      // Extract latest extension target date map & Admin Done task IDs by taskId from history
      const latestExtensionTargetMap = new Map();
      const adminDoneTaskIdsSet = new Set();
      if (Array.isArray(processedHistoryData)) {
        for (let i = 0; i < processedHistoryData.length; i++) {
          const h = processedHistoryData[i];
          if (!h) continue;
          const tId = String(h["col1"] !== undefined && h["col1"] !== null ? h["col1"] : "").replace(/\.0$/, '').trim();
          const act = String(h["col2"] || "").toLowerCase().trim();
          const tgt = String(h["col3"] || "").trim();
          if (tId && act.includes("extend") && tgt && !latestExtensionTargetMap.has(tId)) {
            latestExtensionTargetMap.set(tId, tgt);
          }
          const adm = String(h["col15"] || "").trim().toLowerCase();
          if (tId && (adm === "admin done" || adm === "done")) {
            adminDoneTaskIdsSet.add(tId);
          }
        }
      }

      let rows = [];
      if (data.table && data.table.rows) {
        rows = data.table.rows;
      } else if (Array.isArray(data)) {
        rows = data;
      } else if (data.values) {
        rows = data.values.map((row) => ({
          c: row.map((val) => ({ v: val })),
        }));
      }

      const isGviz = Boolean(data && data.table && data.table.rows);

      rows.forEach((row, rowIndex) => {
        let rowValues = [];
        if (row.c) {
          rowValues = row.c.map((cell) => {
            if (!cell) return "";
            if (cell.f !== undefined && cell.f !== null && String(cell.f).trim() !== "") {
              return String(cell.f).trim();
            }
            return cell.v !== undefined && cell.v !== null ? cell.v : "";
          });
        } else if (Array.isArray(row)) {
          rowValues = row;
        } else {
          return;
        }

        // Header check: skip if row contains column titles
        const col0 = String(rowValues[0] || "").toLowerCase().trim();
        const col1 = String(rowValues[1] || "").toLowerCase().trim();
        if (col0 === "timestamp" || col1 === "task id" || col1 === "taskid") {
          return;
        }

        // Exact Google Sheets row index calculation:
        // In GViz data.table.rows, index 0 is Google Sheet Row 2.
        // Therefore googleSheetsRowIndex is rowIndex + 2 for GViz (or rowIndex + 1 if raw array had header at row 0).
        const googleSheetsRowIndex = isGviz ? (rowIndex + 2) : (rowIndex + 1);
        const taskId = rowValues[1] !== undefined && rowValues[1] !== null ? String(rowValues[1]).replace(/\.0$/, '').trim() : "";
        const assignedTo = rowValues[4] ? String(rowValues[4]).trim().toLowerCase() : "";
        if (activeUsersLowerSet.size > 0 && assignedTo && !activeUsersLowerSet.has(assignedTo)) return;

        const stableId = taskId
          ? `task_${taskId}_${googleSheetsRowIndex}`
          : `row_${googleSheetsRowIndex}_${Math.random()
            .toString(36)
            .substring(2, 15)}`;

        const rowData = {
          _id: stableId,
          _rowIndex: googleSheetsRowIndex,
          _taskId: taskId,
        };

        // Map all columns — use module-level parser
        for (let i = 0; i < 23; i++) {
          if (i === 0 || i === 6 || i === 10 || i === 16) {
            rowData[`col${i}`] = rowValues[i]
              ? parseGoogleSheetsDateStr(String(rowValues[i]))
              : "";
          } else {
            rowData[`col${i}`] = rowValues[i] || "";
          }
        }

        // If task has an Update Date in col16 (Column Q), ensure col10 reflects that latest deadline
        if (rowData["col16"] && (!rowData["col10"] || rowData["col10"] === rowData["col6"])) {
          rowData["col10"] = rowData["col16"];
        }

        // If task was extended in history, ensure col10 reflects the latest target date
        const extTarget = latestExtensionTargetMap.get(taskId);
        if (extTarget && (!rowData["col10"] || rowData["col10"] === rowData["col6"])) {
          rowData["col10"] = parseGoogleSheetsDateStr(extTarget);
        }

        // Auto-correct Planned vs Pending status based on deadline date vs today
        const deadlineStr = rowData["col16"] || rowData["col10"] || rowData["col6"];
        const deadlineDate = parseDateFromDDMMYYYY(deadlineStr);
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const currentStatus = String(rowData["col20"] || "").trim();
        if (!currentStatus || currentStatus === "Pending" || currentStatus === "Planned") {
          if (deadlineDate && deadlineDate > today) {
            rowData["col20"] = "Planned";
          } else if (deadlineDate && deadlineDate <= today && !rowData["col11"]) {
            rowData["col20"] = "Pending";
          }
        }

        const isAdmin = (userRole || "").toLowerCase().trim() === "admin" || sessionStorage.getItem("isAdmin") === "true";

        // Store for scoring calculation (filtered only by user if not admin, but KEEP "Done" tasks)
        const isUserMatch =
          isAdmin ||
          (rowData["col4"] &&
            rowData["col4"].toLowerCase().trim() ===
            username.toLowerCase().trim());
        if (isUserMatch) {
          rawDelegationList.push(rowData);
        }

        // ✅ User filtering logic
        if (!isAdmin) {
          const taskAssignedTo = rowData["col4"]; // Column E (Name)
          if (
            !taskAssignedTo ||
            taskAssignedTo.toLowerCase().trim() !== username.toLowerCase().trim()
          ) {
            return; // Skip if not assigned to this user
          }
        }

        // ✅ NEW: Filter out "Done" and "Leave" tasks from regular view
        const taskStatus = rowData["col20"]; // Column U (Status)
        const taskAssignedTo = rowData["col4"] || "";
        const taskStartDateStr = rowData["col6"];
        const taskDateObj = parseDateFromDDMMYYYY(taskStartDateStr);
        let isLeave = (rowData["col16"] && rowData["col16"].toString().trim().toLowerCase() === "leave") ||
          (rowData["col12"] && rowData["col12"].toString().trim().toLowerCase() === "leave");

        if (taskDateObj && taskAssignedTo) {
          const isL = leavesList.some(l => {
            if (l.username !== taskAssignedTo.trim().toLowerCase()) return false;
            if (l.targetSheet !== "both" && l.targetSheet !== "DELEGATION") return false;

            const startD = new Date(l.startDateObj);
            const endD = new Date(l.endDateObj);
            startD.setHours(0, 0, 0, 0);
            endD.setHours(23, 59, 59, 999);
            return taskDateObj >= startD && taskDateObj <= endD;
          });
          if (isL) {
            isLeave = true;
            rowData["col16"] = "Leave";
            rowData["col12"] = "Leave";
          }
        }

        let isHoliday = false;
        if (taskDateObj) {
          const formattedDate = formatDateToDDMMYYYY(taskDateObj);
          if (holidayDates.has(formattedDate)) {
            isHoliday = true;
          }
        }
        if (isHoliday) {
          isLeave = true;
          rowData["col16"] = "Leave";
          rowData["col12"] = "Leave";
          rowData["col20"] = "Leave";
        }

        // Filter out tasks already marked Admin Done in DELEGATION sheet (col19) or DELEGATION DONE (col15) or Done
        const adminDoneCol = (rowData["col19"] || "").toString().trim().toLowerCase();
        if (adminDoneCol === "admin done" || adminDoneCol === "done" || adminDoneTaskIdsSet.has(taskId)) {
          return;
        }
        if (taskStatus && taskStatus.toString().trim().toLowerCase() === "done") {
          return; // Skip Done tasks from regular view
        }

        if (isLeave) {
          const taskAssignedTo = rowData["col4"];
          const isUserMatch = isAdmin || (taskAssignedTo && taskAssignedTo.toLowerCase().trim() === username.toLowerCase().trim());
          if (isUserMatch) {
            processedHistoryData.push(rowData);
          }
          return; // Skip Leave tasks from regular view
        }

        allDelegationData.push(rowData);
      });

      setCachedData(cacheKey, {
        processedHistoryData,
        rawDelegationList,
        allDelegationData
      });
      processFetchedData(data, processedHistoryData, rawDelegationList, allDelegationData);
      setLoading(false);
    } catch (error) {
      if (error.name === 'AbortError') {
        return;
      }
      console.error("Error fetching sheet data:", error);
      setError("Failed to load account data: " + error.message);
      setLoading(false);
    }
  }, [
    userRole,
    username,
  ]);

  useEffect(() => {
    const controller = new AbortController();
    fetchSheetData(controller.signal);
    return () => controller.abort();
  }, [fetchSheetData, location.key]);

  const handleSelectItem = useCallback((id, isChecked) => {
    setSelectedItems((prev) => {
      const newSelected = new Set(prev);

      if (isChecked) {
        newSelected.add(id);
        setStatusData((prevStatus) => ({ ...prevStatus, [id]: "Done" }));
      } else {
        newSelected.delete(id);
        setAdditionalData((prevData) => {
          const newAdditionalData = { ...prevData };
          delete newAdditionalData[id];
          return newAdditionalData;
        });
        setRemarksData((prevRemarks) => {
          const newRemarksData = { ...prevRemarks };
          delete newRemarksData[id];
          return newRemarksData;
        });
        setStatusData((prevStatus) => {
          const newStatusData = { ...prevStatus };
          delete newStatusData[id];
          return newStatusData;
        });
        setNextTargetDate((prevDate) => {
          const newDateData = { ...prevDate };
          delete newDateData[id];
          return newDateData;
        });
      }

      return newSelected;
    });
  }, []);

  const handleCheckboxClick = useCallback(
    (e, id) => {
      e.stopPropagation();
      const isChecked = e.target.checked;
      handleSelectItem(id, isChecked);
    },
    [handleSelectItem]
  );

  const handleSelectAllItems = useCallback((e) => {
    if (userRole === "admin") {
      if (e.target.checked) {
        const allIds = new Set(filteredAccountData.map((item) => item._id));
        setSelectedItems(allIds);
        setStatusData((prev) => {
          const updated = { ...prev };
          filteredAccountData.forEach((item) => {
            if (!updated[item._id] && item["col20"] === "Verify Pending") {
              updated[item._id] = "Done";
            }
          });
          return updated;
        });
      } else {
        setSelectedItems(new Set());
      }
      return;
    }
    if (e && e.stopPropagation) e.stopPropagation();
    if (e && e.preventDefault) e.preventDefault();
    setShowSelectAllWarning(true);
    return false;
  }, [userRole, filteredAccountData]);

  const handleImageUpload = useCallback(async (id, e) => {
    const file = e.target.files[0];
    if (!file) return;

    setAccountData((prev) =>
      prev.map((item) => (item._id === id ? { ...item, image: file } : item))
    );
  }, []);

  const handleStatusChange = useCallback((id, value) => {
    setStatusData((prev) => ({ ...prev, [id]: value }));
    if (value === "Done") {
      setNextTargetDate((prev) => {
        const newDates = { ...prev };
        delete newDates[id];
        return newDates;
      });
    }
  }, []);

  const handleNextTargetDateChange = useCallback((id, value) => {
    setNextTargetDate((prev) => ({ ...prev, [id]: value }));
  }, []);

  const fileToBase64 = useCallback((file) => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = () => resolve(reader.result);
      reader.onerror = (error) => reject(error);
    });
  }, []);

  const getStatusColor = useCallback((status) => {
    switch (status) {
      case "Pending":
        return "bg-red-100 text-red-800";
      case "Verify Pending":
        return "bg-blue-100 text-blue-800";
      case "Planned":
        return "bg-yellow-100 text-yellow-800";
      case "Done":
        return "bg-green-100 text-green-800";
      default:
        return "bg-gray-100 text-gray-800";
    }
  }, []);

  const toggleHistory = useCallback(() => {
    setShowHistory((prev) => !prev);
    resetFilters();
  }, [resetFilters]);

  const handleSubmit = async () => {
    const selectedItemsArray = Array.from(selectedItems);

    if (selectedItemsArray.length === 0) {
      alert("Please select at least one item to submit");
      return;
    }

    const missingStatus = selectedItemsArray.filter((id) => !statusData[id]);
    if (missingStatus.length > 0) {
      alert(
        `Please select a status for all selected items. ${missingStatus.length} item(s) are missing status.`
      );
      return;
    }

    const missingNextDate = selectedItemsArray.filter(
      (id) => statusData[id] === "Extend date" && !nextTargetDate[id]
    );
    if (missingNextDate.length > 0) {
      alert(
        `Please select a next target date for all items with "Extend date" status. ${missingNextDate.length} item(s) are missing target date.`
      );
      return;
    }

    const missingRequiredImages = selectedItemsArray.filter((id) => {
      const item = accountData.find((account) => account._id === id);
      if (userRole === "admin" && item && item["col20"] === "Verify Pending") {
        return false; // User already submitted/uploaded; Admin is only verifying
      }
      const requiresAttachment =
        item["col9"] && item["col9"].toUpperCase() === "YES";
      return requiresAttachment && !item.image;
    });

    if (missingRequiredImages.length > 0) {
      alert(
        `Please upload images for all required attachments. ${missingRequiredImages.length} item(s) are missing required images.`
      );
      return;
    }

    setIsSubmitting(true);

    try {
      const today = new Date();
      const dateForSubmission = formatDateForGoogleSheets(today);

      // Separate tasks by type: Verify Pending vs Regular tasks
      const verifyPendingTasks = [];
      const regularTasks = [];

      selectedItemsArray.forEach((id) => {
        const item = accountData.find((account) => account._id === id);
        const isVerifyPending = item["col20"] === "Verify Pending";

        if (isVerifyPending) {
          verifyPendingTasks.push({ id, item });
        } else {
          regularTasks.push({ id, item });
        }
      });

      // Process Verify Pending tasks (update existing records in DELEGATION DONE)
      if (verifyPendingTasks.length > 0) {
        await processVerifyPendingTasks(verifyPendingTasks, statusData);

        // Update local historyData status to Admin Done
        setHistoryData(prev =>
          prev.map(historyItem => {
            const match = verifyPendingTasks.find(t => String(t.item["col1"]).trim() === String(historyItem["col1"]).trim());
            if (match) {
              return { ...historyItem, col2: "Admin Done" };
            }
            return historyItem;
          })
        );
      }

      // Process Regular tasks (create new records in DELEGATION DONE)
      if (regularTasks.length > 0) {
        await processRegularTasks(regularTasks, dateForSubmission, remarksData, nextTargetDate, statusData);

        // Prepend new history entries locally
        const newHistoryEntries = regularTasks.map(({ id, item }) => {
          const submittedStatus = statusData[id] || "";
          const finalStatus = (userRole === "admin" && submittedStatus === "Done") ? "Admin Done" : submittedStatus;
          const pointsEarned = calculateSingleTaskPoints(item, finalStatus, historyData);

          let formattedNextTargetDate = "";
          if (nextTargetDate[id]) {
            const convertedDate = convertToGoogleSheetsDate(nextTargetDate[id]);
            formattedNextTargetDate = convertedDate.formatted;
          }

          return {
            _id: `temp_hist_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            _rowIndex: 99999,
            col0: dateForSubmission.formatted,
            col1: item["col1"] || "",
            col2: finalStatus,
            col3: formattedNextTargetDate,
            col4: remarksData[id] || "",
            col5: item.image instanceof File ? URL.createObjectURL(item.image) : "",
            col6: "",
            col7: username,
            col8: item["col5"] || "",
            col9: item["col3"] || "",
            col10: pointsEarned
          };
        });

        setHistoryData(prev => [...newHistoryEntries, ...prev]);
      }

      // Update local state:
      // If task was marked "Extend date", keep it in the active list with its new Planned Date, status, and remarks!
      // Only tasks marked "Done" or "Admin Done" are removed from active pending tasks.
      const extendedMap = new Map();
      regularTasks.forEach(({ id, item }) => {
        if (statusData[id] === "Extend date") {
          let formattedNextTargetDate = "";
          if (nextTargetDate[id]) {
            const convertedDate = convertToGoogleSheetsDate(nextTargetDate[id]);
            formattedNextTargetDate = convertedDate.formatted;
          }
          extendedMap.set(item._id, {
            newPlannedDate: formattedNextTargetDate,
            newRemarks: remarksData[id] || item["col14"] || "",
          });
        }
      });

      setAccountData((prev) =>
        prev
          .map((item) => {
            if (extendedMap.has(item._id)) {
              const ext = extendedMap.get(item._id);
              const extDate = ext.newPlannedDate ? parseDateFromDDMMYYYY(ext.newPlannedDate) : null;
              const today = new Date();
              today.setHours(0, 0, 0, 0);
              const isFuture = extDate && extDate > today;
              return {
                ...item,
                col10: ext.newPlannedDate || item["col10"],
                col16: ext.newPlannedDate || item["col16"],
                col13: "Extend date",
                col14: ext.newRemarks,
                col20: isFuture ? "Planned" : "Pending",
              };
            }
            return item;
          })
          .filter((item) => {
            if (selectedItems.has(item._id)) {
              const st = statusData[item._id];
              if (st === "Done" || st === "Admin Done") return false;
            }
            return true;
          })
      );

      setUnfilteredDelegationData((prev) =>
        prev.map((item) => {
          if (extendedMap.has(item._id)) {
            const ext = extendedMap.get(item._id);
            const extDate = ext.newPlannedDate ? parseDateFromDDMMYYYY(ext.newPlannedDate) : null;
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            const isFuture = extDate && extDate > today;
            return {
              ...item,
              col10: ext.newPlannedDate || item["col10"],
              col16: ext.newPlannedDate || item["col16"],
              col13: "Extend date",
              col14: ext.newRemarks,
              col20: isFuture ? "Planned" : "Pending",
            };
          }
          if (selectedItems.has(item._id)) {
            const st = statusData[item._id];
            if (st === "Done" || st === "Admin Done") {
              return {
                ...item,
                col11: dateForSubmission.formatted,
                col13: userRole === "admin" ? "Admin Done" : "Done",
                col20: userRole === "admin" ? "Admin Done" : "Done"
              };
            }
          }
          return item;
        })
      );

      const successMessage = [];
      if (verifyPendingTasks.length > 0) {
        successMessage.push(`marked ${verifyPendingTasks.length} Verify Pending tasks as Done`);
      }
      if (regularTasks.length > 0) {
        successMessage.push(`submitted ${regularTasks.length} regular tasks`);
      }

      setSuccessMessage(
        `Successfully ${successMessage.join(' and ')}!`
      );
      setSelectedItems(new Set());
      setAdditionalData({});
      setRemarksData({});
      setStatusData({});
      setNextTargetDate({});

      // Silent background re-fetch after submit (no full page loading overlay)
      setTimeout(() => {
        clearDelegationCache(CONFIG.SOURCE_SHEET_NAME);
        fetchSheetData(null, true);
      }, 500);
    } catch (error) {
      console.error("Submission error:", error);
      alert("Failed to submit task records: " + error.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  // NEW: Process Verify Pending tasks (update existing records)
  const processVerifyPendingTasks = async (tasks, statusData) => {
    try {
      // Gather all updates into a single array
      const allUpdates = tasks.map(({ id, item }) => {
        const existingHistoryItem = historyData.find(
          history => history["col1"] === item["col1"] // Match by Task ID
        );

        if (!existingHistoryItem) {
          throw new Error(`No existing record found for Verify Pending task: ${item["col1"]}`);
        }

        return {
          taskId: item["col1"],
          rowIndex: existingHistoryItem._rowIndex,
          adminDoneStatus: "Admin Done"
        };
      });

      if (allUpdates.length === 0) return;

      const formData = new FormData();
      formData.append("sheetName", CONFIG.TARGET_SHEET_NAME);
      formData.append("action", "updateAdminDone");
      formData.append("rowData", JSON.stringify(allUpdates)); // Send entire batch in one request

      const response = await fetch(CONFIG.APPS_SCRIPT_URL, {
        method: "POST",
        body: formData,
        redirect: "follow",
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const responseText = await response.text();
      let result;
      try {
        result = JSON.parse(responseText);
      } catch (e) {
        if (responseText.includes("Google Apps Script is running") || responseText.includes("success") || responseText.toLowerCase().includes("ok")) {
          result = { success: true };
        } else {
          throw new Error(responseText.slice(0, 100));
        }
      }

      if (result && result.success === false) {
        throw new Error(result.error || "Failed to update Verify Pending tasks");
      }

      return result;
    } catch (error) {
      console.error("Batch update error:", error);
      throw error;
    }
  };

  const calculateSingleTaskPoints = (taskItem, statusDataVal, historyDataList) => {
    const taskId = taskItem["col1"];
    const taskWeight = parseInt(taskItem["col21"], 10) || 3; // Col V is col21

    // Count extensions
    let extensionCount = 0;
    if (historyDataList && Array.isArray(historyDataList)) {
      extensionCount = historyDataList.filter(
        (h) => String(h["col1"]).trim() === String(taskId).trim() && String(h["col2"]).toLowerCase() === "extend date"
      ).length;
    }

    if (statusDataVal === "Extend Date" || statusDataVal === "Extended") {
      extensionCount += 1;
    }

    // Calculate delay days
    let delayDays = 0;
    const dueDateStr = taskItem["col10"];
    const startDateStr = taskItem["col6"];

    const parseDDMMYYYY = (dStr) => {
      if (!dStr) return null;
      const parts = dStr.split("/");
      if (parts.length === 3) {
        return new Date(parts[2], parts[1] - 1, parts[0]);
      }
      return null;
    };

    const cutoffDate = new Date(2026, 7, 1); // August 1, 2026
    cutoffDate.setHours(0, 0, 0, 0);

    const deadlineDate = parseDDMMYYYY(dueDateStr || startDateStr);
    if (deadlineDate) {
      if (deadlineDate < cutoffDate) {
        extensionCount = 0;
        delayDays = 0;
      } else {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        if (today > deadlineDate) {
          delayDays = calculateBusinessDelayDays(deadlineDate, today, holidayDates);
        }
      }
    }

    // Calculate extension penalty on task reward
    let extensionPenalty = 0;
    if (taskWeight === 3) {
      if (extensionCount === 1) extensionPenalty = 1;
      else if (extensionCount >= 2) extensionPenalty = 2;
    } else if (taskWeight === 5) {
      if (extensionCount === 1) extensionPenalty = 1;
      else if (extensionCount >= 2) extensionPenalty = 3;
    } else if (taskWeight === 10) {
      if (extensionCount === 1) extensionPenalty = 2;
      else if (extensionCount === 2) extensionPenalty = 4;
      else if (extensionCount >= 3) extensionPenalty = 9;
    }

    // Calculate delay penalty on task reward
    let delayPenaltyOnTask = 0;
    if (delayDays > 0) {
      if (taskWeight === 3) {
        if (delayDays === 1) delayPenaltyOnTask = 1;
        else if (delayDays === 2) delayPenaltyOnTask = 2;
        else delayPenaltyOnTask = 3;
      } else if (taskWeight === 5) {
        if (delayDays === 1) delayPenaltyOnTask = 1;
        else if (delayDays === 2) delayPenaltyOnTask = 3;
        else delayPenaltyOnTask = 5;
      } else if (taskWeight === 10) {
        if (delayDays === 1) delayPenaltyOnTask = 1;
        else if (delayDays === 2) delayPenaltyOnTask = 2;
        else if (delayDays === 3) delayPenaltyOnTask = 5;
        else delayPenaltyOnTask = 10;
      }
    }

    const points = Math.max(0, taskWeight - extensionPenalty - delayPenaltyOnTask);
    return points;
  };

  const processRegularTasks = async (tasks, dateForSubmission, remarksData, nextTargetDate, statusData) => {
    const preparedRows = await Promise.all(
      tasks.map(async ({ id, item }) => {
        let imageUrl = "";

        if (item.image instanceof File) {
          try {
            const base64Data = await fileToBase64(item.image);

            const uploadFormData = new FormData();
            uploadFormData.append("action", "uploadFile");
            uploadFormData.append("base64Data", base64Data);
            uploadFormData.append(
              "fileName",
              `task_${item["col1"]}_${Date.now()}.${item.image.name
                .split(".")
                .pop()}`
            );
            uploadFormData.append("mimeType", item.image.type);
            uploadFormData.append("folderId", CONFIG.DRIVE_FOLDER_ID);

            const uploadResponse = await fetch(CONFIG.APPS_SCRIPT_URL, {
              method: "POST",
              body: uploadFormData,
              redirect: "follow",
            });

            const uploadText = await uploadResponse.text();
            let uploadResult = {};
            try {
              uploadResult = JSON.parse(uploadText);
            } catch (e) {
              uploadResult = { success: false, error: uploadText };
            }
            if (uploadResult && uploadResult.success) {
              imageUrl = uploadResult.fileUrl;
            }
          } catch (uploadError) {
            console.error("Error uploading image:", uploadError);
          }
        }

        // Format the next target date properly if it exists
        let formattedNextTargetDate = "";
        if (nextTargetDate[id]) {
          const convertedDate = convertToGoogleSheetsDate(nextTargetDate[id]);
          formattedNextTargetDate = convertedDate.formatted;
        }

        const submittedStatus = statusData[id] || "";
        const finalStatus = (userRole === "admin" && submittedStatus === "Done") ? "Admin Done" : submittedStatus;

        // Calculate point value for this specific submission
        const pointsEarned = calculateSingleTaskPoints(item, finalStatus, historyData);

        // Return array representation of row data
        return [
          dateForSubmission.formatted,
          item["col1"] || "",
          finalStatus,
          formattedNextTargetDate,
          remarksData[id] || "",
          imageUrl,
          "", // Column G
          username, // Column H - Store the logged-in username
          item["col5"] || "", // Column I - Task description from col5
          item["col3"] || "", // Column J - Given By from original task
          pointsEarned // Column K - Points earned
        ];
      })
    );

    // Submit all rows at once using batchInsertRows action
    if (preparedRows.length > 0) {
      const insertFormData = new FormData();
      insertFormData.append("sheetName", CONFIG.TARGET_SHEET_NAME);
      insertFormData.append("action", "batchInsertRows");
      insertFormData.append("rowsData", JSON.stringify(preparedRows));

      // Add date formatting hints
      insertFormData.append("dateFormat", "DD/MM/YYYY");
      insertFormData.append("timestampColumn", "0");
      insertFormData.append("nextTargetDateColumn", "3");

      const dateMetadata = {
        columns: {
          0: { type: "date", format: "DD/MM/YYYY" },
          3: { type: "date", format: "DD/MM/YYYY" },
        },
      };
      insertFormData.append("dateMetadata", JSON.stringify(dateMetadata));

      const response = await fetch(CONFIG.APPS_SCRIPT_URL, {
        method: "POST",
        body: insertFormData,
        redirect: "follow",
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const responseText = await response.text();
      let result;
      try {
        result = JSON.parse(responseText);
      } catch (e) {
        if (responseText.includes("Google Apps Script is running") || responseText.includes("success") || responseText.toLowerCase().includes("ok")) {
          result = { success: true };
        } else {
          throw new Error(responseText.slice(0, 100));
        }
      }

      if (result && result.success === false) {
        throw new Error(result.error || "Failed to batch insert regular tasks");
      }

      // CRITICAL: Update source DELEGATION sheet (Column K for Extended Date, Column L for Actual Date, Column N for Status, Column O for Remarks)
      const updatePromises = tasks.map(async ({ id, item }) => {
        if (!item._rowIndex || item._rowIndex < 2) return;

        const submittedStatus = statusData[id] || "";
        const isExtend = submittedStatus === "Extend date";
        const isDone = submittedStatus === "Done";

        let formattedNextTargetDate = "";
        if (nextTargetDate[id]) {
          const convertedDate = convertToGoogleSheetsDate(nextTargetDate[id]);
          formattedNextTargetDate = convertedDate.formatted;
        }

        const updateFormData = new FormData();
        updateFormData.append("sheetName", CONFIG.SOURCE_SHEET_NAME);
        updateFormData.append("action", "update");
        updateFormData.append("rowIndex", String(item._rowIndex));
        updateFormData.append("taskId", String(item._taskId || item["col1"] || "").replace(/\.0$/, '').trim());

        const rowData = Array(23).fill("");

        if (isExtend) {
          // IMPORTANT: Do NOT write to Column Q (index 16), Column K (index 10), or Column N (index 13)!
          // In the DELEGATION Google Sheet, Column Q (Update Date) is an ARRAYFORMULA that automatically
          // pulls the Next Target Date from the "DELEGATION DONE" sheet (where batchInsertRows just inserted this task).
          // Writing text/date directly into Column Q causes:
          // "#REF! Error: Array result was not expanded because it would overwrite data in Q..."
          // which wipes out all update dates and planned dates across all rows!
          // When Column Q is left alone, Google Sheets automatically populates Column Q, K, and N!
          if (remarksData[id]) {
            rowData[14] = remarksData[id]; // Column O (Remarks)
          }
        } else if (isDone) {
          // IMPORTANT: Do NOT write to Column L (index 11)!
          // In the DELEGATION Google Sheet, Column L (Actual) is an ARRAYFORMULA that automatically
          // retrieves completion dates from the "DELEGATION DONE" sheet (where batchInsertRows just inserted this task).
          // Writing text/date directly into Column L causes:
          // "#REF! Error: Array result was not expanded because it would overwrite data in L..."
          // which wipes out all actual completion dates across all tasks in Column L!
          if (remarksData[id]) {
            rowData[14] = remarksData[id]; // Column O (Remarks)
          }
          if (userRole === "admin") {
            rowData[19] = "Admin Done"; // Column T (Admin Done)
          }
        }

        // Only send update to DELEGATION sheet if there is actual data to write (Remarks, Update Date, Admin Done)
        const hasDataToUpdate = rowData.some((val) => val !== "");
        if (!hasDataToUpdate) return;

        updateFormData.append("rowData", JSON.stringify(rowData));

        try {
          await fetch(CONFIG.APPS_SCRIPT_URL, {
            method: "POST",
            body: updateFormData,
            redirect: "follow",
          });
        } catch (err) {
          console.warn("Failed to update source DELEGATION row for task " + item["col1"], err);
        }
      });

      await Promise.all(updatePromises);

      return result;
    }
  };

  const handleEditRemarks = async (id, currentRemarks, historyItem) => {
    try {
      const formData = new FormData();
      formData.append("sheetName", CONFIG.TARGET_SHEET_NAME);
      formData.append("action", "update");
      formData.append("rowIndex", historyItem._rowIndex);

      // Create row data array with empty values for all columns except remarks
      const rowData = Array(16).fill(""); // Create empty array for 16 columns
      rowData[4] = tempRemarks[id] || currentRemarks || ""; // Column E (index 4) is remarks

      formData.append("rowData", JSON.stringify(rowData));

      const response = await fetch(CONFIG.APPS_SCRIPT_URL, {
        method: "POST",
        body: formData,
        redirect: "follow",
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const responseText = await response.text();
      let result;
      try {
        result = JSON.parse(responseText);
      } catch (e) {
        if (responseText.includes("Google Apps Script is running") || responseText.includes("success") || responseText.toLowerCase().includes("ok")) {
          result = { success: true };
        } else {
          throw new Error(responseText.slice(0, 100));
        }
      }

      if (result && result.success) {
        // Update local state
        setHistoryData((prev) =>
          prev.map((item) =>
            item._id === id
              ? { ...item, col4: tempRemarks[id] || currentRemarks || "" }
              : item
          )
        );
        setEditingRemarks((prev) => ({ ...prev, [id]: false }));
        setSuccessMessage("Remarks updated successfully!");

        // Clear temporary remarks
        setTempRemarks((prev) => {
          const newTemp = { ...prev };
          delete newTemp[id];
          return newTemp;
        });
      } else {
        throw new Error(result.error || "Failed to update remarks");
      }
    } catch (error) {
      console.error("Error updating remarks:", error);
      setSuccessMessage(`Failed to update remarks: ${error.message}`);
    }
  };

  const selectedItemsCount = selectedItems.size;

  // NEW: Admin functions for history management
  const handleMarkMultipleDone = async () => {
    if (selectedHistoryItems.length === 0) {
      return;
    }
    if (markingAsDone) return;

    // Open confirmation modal
    setConfirmationModal({
      isOpen: true,
      itemCount: selectedHistoryItems.length,
    });
  };

  // NEW: Confirmation modal component
  const ConfirmationModal = ({ isOpen, itemCount, onConfirm, onCancel }) => {
    if (!isOpen || typeof document === "undefined") return null;

    return createPortal(
      <div
        className="fixed inset-0 flex items-center justify-center p-4 bg-black/60"
        style={{ zIndex: 999999 }}
        onClick={onCancel}
      >
        <div
          className="bg-white rounded-2xl shadow-2xl p-6 max-w-md w-full mx-4 border border-purple-100 animate-fade-in"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-center mb-4">
            <div className="bg-amber-100 text-amber-600 rounded-full p-3 mr-3">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                className="h-6 w-6"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                />
              </svg>
            </div>
            <h2 className="text-xl font-bold text-gray-800">
              Mark Items as Admin Done
            </h2>
          </div>

          <p className="text-gray-600 text-center mb-6 text-sm font-medium">
            Are you sure you want to mark {itemCount}{" "}
            {itemCount === 1 ? "item" : "items"} as Admin Done?
          </p>

          <div className="flex justify-center space-x-3">
            <button
              onClick={onCancel}
              className="px-4 py-2 bg-slate-100 text-slate-700 font-bold text-xs rounded-xl hover:bg-slate-200 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              onClick={onConfirm}
              className="px-5 py-2 bg-green-600 text-white font-bold text-xs rounded-xl hover:bg-green-700 shadow-md transition-colors cursor-pointer"
            >
              Confirm
            </button>
          </div>
        </div>
      </div>,
      document.body
    );
  };

  const confirmMarkDone = async () => {
    setConfirmationModal({ isOpen: false, itemCount: 0 });
    setMarkingAsDone(true);

    try {
      const submissionData = selectedHistoryItems.map((historyItem) => ({
        taskId: historyItem["col1"],
        rowIndex: historyItem._rowIndex,
        adminDoneStatus: "Admin Done",
      }));

      const formData = new FormData();
      formData.append("sheetName", CONFIG.TARGET_SHEET_NAME);
      formData.append("action", "updateAdminDone");
      formData.append("rowData", JSON.stringify(submissionData));

      const response = await fetch(CONFIG.APPS_SCRIPT_URL, {
        method: "POST",
        body: formData,
        redirect: "follow",
      });

      if (!response.ok)
        throw new Error(`HTTP error! status: ${response.status}`);

      const responseText = await response.text();
      let result;
      try {
        result = JSON.parse(responseText);
      } catch (e) {
        if (responseText.includes("Google Apps Script is running") || responseText.includes("success") || responseText.toLowerCase().includes("ok")) {
          result = { success: true };
        } else {
          throw new Error(responseText.slice(0, 100));
        }
      }

      if (result && result.success) {
        // Update local state to reflect the changes without refetching
        setHistoryData((prev) =>
          prev.map((item) => {
            if (
              selectedHistoryItems.some((selected) => selected._id === item._id)
            ) {
              return { ...item, col15: "Admin Done" };
            }
            return item;
          })
        );

        setSuccessMessage(
          `Successfully marked ${selectedHistoryItems.length} items as Admin Done!`
        );
        setSelectedHistoryItems([]);

        // Refresh the data to ensure sync with sheet (bypass cache)
        setTimeout(() => {
          clearDelegationCache(CONFIG.SOURCE_SHEET_NAME);
          fetchSheetData(null, true);
        }, 1000);
      } else {
        throw new Error(result.error || "Failed to mark items as Admin Done");
      }
    } catch (error) {
      console.error("Error marking tasks as Admin Done:", error);
      setSuccessMessage(`Failed to mark tasks as Admin Done: ${error.message}`);
    } finally {
      setMarkingAsDone(false);
    }
  };

  return (
    <AdminLayout>
      <div className="space-y-6 relative min-h-[500px]">
        {/* Compact Clean Top Controls Header */}
        <div className="bg-white p-3 rounded-xl border border-purple-100 shadow-sm flex flex-col gap-3">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            {/* Title & Badge */}
            <div className="flex items-center gap-3">
              <h1 className="text-xl md:text-2xl font-black tracking-tight text-purple-700 whitespace-nowrap">
                {showHistory ? CONFIG.PAGE_CONFIG.historyTitle : CONFIG.PAGE_CONFIG.title}
              </h1>
              <span className="text-[11px] bg-purple-100 text-purple-700 font-bold px-2.5 py-0.5 rounded-full whitespace-nowrap">
                {showHistory ? scoringSummary.completedTasks : (scoringSummary.totalTasks - scoringSummary.completedTasks)} / {scoringSummary.totalTasks} Tasks
              </span>
            </div>

            {/* Controls: Search, Staff Filter, Buttons */}
            <div className="flex flex-wrap items-center gap-2.5">
              {/* Task Search Input */}
              <div className="relative min-w-[200px] max-w-xs flex-1">
                <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-2.5">
                  <Search className="text-purple-400" size={14} />
                </div>
                <input
                  type="text"
                  placeholder={showHistory ? "Search Task ID..." : "Search tasks..."}
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-8 pr-3 py-1.5 bg-purple-50/50 border border-purple-200 rounded-lg text-xs text-purple-900 placeholder-purple-400 focus:outline-none focus:ring-2 focus:ring-purple-300 w-full"
                />
              </div>

              {/* Staff Member Search Dropdown for Admin */}
              {userRole === "admin" && (
                <div ref={employeeRef} className="relative min-w-[190px]">
                  <input
                    type="text"
                    placeholder="Staff: All (Type name)..."
                    value={staffSearchText}
                    onChange={(e) => {
                      const txt = e.target.value;
                      setStaffSearchText(txt);
                      setShowSuggestions(true);
                    }}
                    onFocus={() => setShowSuggestions(true)}
                    className="border border-purple-200 rounded-lg px-2.5 py-1.5 text-xs w-full focus:outline-none focus:ring-2 focus:ring-purple-300 shadow-sm uppercase font-semibold bg-purple-50/30 text-purple-900"
                  />
                  {showSuggestions && (
                    <div className="absolute left-0 right-0 mt-1 max-h-60 overflow-y-auto bg-white border border-slate-200 rounded-xl shadow-xl z-50 divide-y divide-slate-100 min-w-[220px]">
                      <div
                        onClick={() => {
                          setNameFilter("");
                          setStaffSearchText("");
                          setShowSuggestions(false);
                        }}
                        className="px-3 py-1.5 hover:bg-purple-50 text-xs font-bold text-slate-500 uppercase cursor-pointer"
                      >
                        All Staff Members (Reset)
                      </div>
                      {uniqueNames.filter(n => n.toLowerCase().includes(staffSearchText.toLowerCase())).map(name => (
                        <div
                          key={name}
                          onClick={() => {
                            setNameFilter(name);
                            setStaffSearchText(name);
                            setShowSuggestions(false);
                          }}
                          className="px-3 py-1.5 hover:bg-purple-600 hover:text-white text-xs font-bold text-slate-700 uppercase cursor-pointer"
                        >
                          {name}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Filters Toggle Button */}
              <button
                onClick={() => setShowFilters(!showFilters)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors shadow-sm ${showFilters ? 'bg-purple-600 text-white border-purple-600' : 'bg-white border-purple-200 text-purple-700 hover:bg-purple-50'
                  }`}
              >
                <Filter className="h-3.5 w-3.5" />
                <span>Filters</span>
              </button>

              {/* History Toggle Button */}
              <button
                onClick={toggleHistory}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-purple-200 text-purple-700 hover:bg-purple-50 transition-colors text-xs font-medium bg-white shadow-sm"
              >
                {showHistory ? (
                  <>
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>Back to Tasks</span>
                  </>
                ) : (
                  <>
                    <History className="h-3.5 w-3.5" />
                    <span>History</span>
                  </>
                )}
              </button>

              {/* Top Submit Button */}
              {!showHistory && (
                <button
                  onClick={handleSubmit}
                  disabled={selectedItemsCount === 0 || isSubmitting}
                  className={`flex items-center justify-center gap-1.5 gradient-bg text-white px-5 py-1.5 rounded-lg focus:outline-none disabled:opacity-50 disabled:cursor-not-allowed transition-all text-xs font-bold shadow-md ${!isSubmitting && selectedItemsCount > 0 ? 'hover:scale-105 active:scale-95' : ''
                    }`}
                >
                  {isSubmitting ? (
                    <>
                      <svg className="animate-spin h-3.5 w-3.5 text-white" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                      </svg>
                      <span>Submitting...</span>
                    </>
                  ) : (
                    <span>✅ Submit ({selectedItemsCount})</span>
                  )}
                </button>
              )}
            </div>
          </div>

          {/* Filter Dropdowns when open */}
          {showFilters && (
            <div className="w-full flex flex-wrap items-center gap-3 pt-2 border-t border-purple-100 text-xs">
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-gray-500">Staff:</span>
                <select
                  id="name-filter"
                  value={nameFilter}
                  onChange={(e) => setNameFilter(e.target.value)}
                  className="border border-purple-200 rounded-md px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-purple-400 uppercase"
                  disabled={userRole !== "admin" && uniqueNames.length <= 1}
                >
                  <option value="">All Staff</option>
                  {uniqueNames.map((name) => (
                    <option key={name} value={name}>{name}</option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-gray-500">Status:</span>
                <select
                  id="status-filter"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="border border-purple-200 rounded-md px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-purple-400"
                >
                  <option value="All Status">All Status ({statusCounts["All Status"]})</option>
                  <option value="Pending">🔴 Pending ({statusCounts["Pending"]})</option>
                  <option value="Verify Pending">🔍 Verify Pending ({statusCounts["Verify Pending"]})</option>
                  <option value="Planned">🟡 Planned ({statusCounts["Planned"]})</option>
                </select>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-gray-500">From:</span>
                <input
                  type="date"
                  value={toInputDateFormat(dateRange.start)}
                  onChange={(e) => setDateRange(prev => ({ ...prev, start: e.target.value }))}
                  className="border border-purple-200 rounded-md px-2 py-1 text-xs focus:outline-none"
                />
                <span className="font-semibold text-gray-500">To:</span>
                <input
                  type="date"
                  value={toInputDateFormat(dateRange.end)}
                  onChange={(e) => setDateRange(prev => ({ ...prev, end: e.target.value }))}
                  className="border border-purple-200 rounded-md px-2 py-1 text-xs focus:outline-none"
                />
              </div>

              <button
                onClick={resetFilters}
                className="px-2.5 py-1 text-purple-600 hover:text-purple-800 hover:bg-purple-50 rounded-md border border-purple-200 transition-colors ml-auto font-medium"
              >
                Reset Filters
              </button>
            </div>
          )}
        </div>

        <div className="rounded-lg border border-purple-200 shadow-md bg-white overflow-hidden relative min-h-[300px]">
          {loading && (
            <div className="absolute inset-0 bg-white/80 backdrop-blur-sm z-30 flex flex-col items-center justify-center p-4 rounded-2xl">
              <div className="flex flex-col items-center justify-center space-y-4 max-w-xs w-full text-center font-sans">
                <div className="relative flex items-center justify-center">
                  <svg className="animate-spin h-10 w-10 text-[#9333EA]" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <defs>
                      <linearGradient id="spinner-grad-deleg-inner" x1="0%" y1="0%" x2="100%" y2="100%">
                        <stop offset="0%" stopColor="#9333EA" />
                        <stop offset="100%" stopColor="#DB2777" />
                      </linearGradient>
                    </defs>
                    <circle className="opacity-10" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                    <path className="opacity-90" fill="url(#spinner-grad-deleg-inner)" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                  </svg>
                </div>
                <div className="text-center space-y-1">
                  <p className="text-slate-800 text-xs font-semibold tracking-wide animate-pulse">
                    {funnyMsg}
                  </p>
                  <p className="text-[10px] uppercase font-black tracking-widest bg-gradient-to-r from-[#9333EA] to-[#DB2777] bg-clip-text text-transparent">
                    Loading Tasks...
                  </p>
                </div>
              </div>
            </div>
          )}
          <div className="bg-gradient-to-r from-purple-50 to-pink-50 border-b border-purple-100 p-4 flex justify-between items-center">
            <h2 className="text-purple-700 font-medium flex items-center gap-2">
              <span>
                {showHistory
                  ? `Completed ${CONFIG.SOURCE_SHEET_NAME} Tasks`
                  : `Pending ${CONFIG.SOURCE_SHEET_NAME} Tasks`}
              </span>
              <span className="text-[10px] bg-purple-100 text-purple-700 font-bold px-2 py-0.5 rounded-full">
                {showHistory ? scoringSummary.completedTasks : (scoringSummary.totalTasks - scoringSummary.completedTasks)} / {scoringSummary.totalTasks} Tasks
              </span>
            </h2>
            <p className="text-purple-600 text-sm">
              {showHistory
                ? `${CONFIG.PAGE_CONFIG.historyDescription} for ${userRole === "admin" ? "all" : "your"
                } tasks`
                : CONFIG.PAGE_CONFIG.description}
            </p>
          </div>

          {error ? (
            <div className="bg-red-50 p-4 rounded-md text-red-800 text-center">
              {error}{" "}
              <button
                className="underline ml-2"
                onClick={() => window.location.reload()}
              >
                Try again
              </button>
            </div>
          ) : showHistory ? (
            <>
              {/* Simplified History Filters - Only Date Range */}
              <div className="p-4 border-b border-purple-100 bg-gray-50">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex flex-col">
                    <div className="mb-2 flex items-center">
                      <span className="text-sm font-medium text-purple-700">
                        Filter by Date Range:
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="flex items-center">
                        <label
                          htmlFor="start-date"
                          className="text-sm text-gray-700 mr-1"
                        >
                          From
                        </label>
                        <input
                          id="start-date"
                          type="date"
                          value={toInputDateFormat(startDate)}
                          onChange={(e) => setStartDate(e.target.value)}
                          className="text-sm border border-gray-200 rounded-md p-1"
                        />
                      </div>
                      <div className="flex items-center">
                        <label
                          htmlFor="end-date"
                          className="text-sm text-gray-700 mr-1"
                        >
                          To
                        </label>
                        <input
                          id="end-date"
                          type="date"
                          value={toInputDateFormat(endDate)}
                          onChange={(e) => setEndDate(e.target.value)}
                          className="text-sm border border-gray-200 rounded-md p-1"
                        />
                      </div>
                    </div>
                  </div>

                  {(startDate || endDate || searchTerm) && (
                    <button
                      onClick={resetFilters}
                      className="px-3 py-1 bg-red-100 text-red-700 rounded-md hover:bg-red-200 text-sm"
                    >
                      Clear All Filters
                    </button>
                  )}
                </div>
              </div>

              {/* History Table */}
              <div className="overflow-x-auto sticky top-0 max-h-[calc(100vh-300px)] overflow-y-auto">
                <div className="min-w-full">
                  <table className="min-w-full divide-y divide-gray-200">
                    <thead className="bg-gray-50 sticky top-0 z-10">
                      <tr>
                        {/* NEW: Submission Status Column Header */}
                        <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider min-w-[80px]">
                          Edit
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Submission Status
                        </th>
                        {userRole === "admin" && (
                          <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                            Task Score
                          </th>
                        )}
                        {/* Admin Select Column Header */}
                        {userRole === "admin" && (
                          <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider w-12">
                            <div className="flex flex-col items-center">
                              <input
                                type="checkbox"
                                className="h-4 w-4 rounded border-gray-300 text-green-600 focus:ring-green-500"
                                checked={
                                  filteredHistoryData.filter(
                                    (item) => !isItemAdminDone(item)
                                  ).length > 0 &&
                                  selectedHistoryItems.length ===
                                  filteredHistoryData.filter(
                                    (item) => !isItemAdminDone(item)
                                  ).length
                                }
                                onChange={(e) => {
                                  const unprocessedItems =
                                    filteredHistoryData.filter(
                                      (item) => !isItemAdminDone(item)
                                    );
                                  if (e.target.checked) {
                                    setSelectedHistoryItems(unprocessedItems);
                                  } else {
                                    setSelectedHistoryItems([]);
                                  }
                                }}
                              />
                              <span className="text-xs text-gray-400 mt-1">
                                Admin
                              </span>
                            </div>
                          </th>
                        )}
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Timestamp
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Task ID
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Task
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Remarks
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Status
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Next Target Date
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Uploaded Image
                        </th>
                        {userRole === "admin" && (
                          <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                            User
                          </th>
                        )}
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                          Given By
                        </th>
                        {userRole === "admin" && (
                          <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider bg-gray-50 min-w-[140px]">
                            Admin Done
                          </th>
                        )}
                      </tr>
                    </thead>
                    {loading && (
                      <tbody>
                        <tr>
                          <td colSpan="20" className="text-center py-3 bg-blue-50 border-t border-blue-200">
                            <div className="flex items-center justify-center gap-2">
                              <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-blue-500"></div>
                              <span className="text-blue-600 text-sm">Loading data...</span>
                            </div>
                          </td>
                        </tr>
                      </tbody>
                    )}
                    <tbody className="bg-white divide-y divide-gray-200">
                      {paginatedHistoryData.length > 0 ? (
                        paginatedHistoryData.map((history) => {
                          const isAdminDone = isItemAdminDone(history);
                          const isSelected = selectedHistoryItems.some(
                            (item) => item._id === history._id
                          );
                          const submissionStatus = getSubmissionStatus(
                            history["col1"]
                          ); // NEW: Get submission status
                          const matchingTask = delegationTasksMap.get(
                            String(history["col1"] || "").trim()
                          );

                          return (
                            <tr
                              key={history._id}
                              className={`hover:bg-gray-50 ${isAdminDone ? "opacity-70 bg-gray-100" : ""
                                }`}
                            >
                              <td className="px-3 py-4 min-w-[80px]">
                                {editingRemarks[history._id] ? (
                                  <div className="flex space-x-2">
                                    <button
                                      onClick={() =>
                                        handleEditRemarks(
                                          history._id,
                                          history["col4"],
                                          history
                                        )
                                      }
                                      className="text-green-600 hover:text-green-800"
                                      title="Save"
                                    >
                                      <CheckCircle2 size={20} />
                                    </button>
                                    <button
                                      onClick={() =>
                                        setEditingRemarks((prev) => ({
                                          ...prev,
                                          [history._id]: false,
                                        }))
                                      }
                                      className="text-red-600 hover:text-red-800"
                                      title="Cancel"
                                    >
                                      <X size={20} />
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    onClick={() =>
                                      setEditingRemarks((prev) => ({
                                        ...prev,
                                        [history._id]: true,
                                      }))
                                    }
                                    className="text-blue-600 hover:text-blue-800"
                                    title="Edit Remarks"
                                  >
                                    <Edit size={20} />
                                  </button>
                                )}
                              </td>
                              {/* NEW: Submission Status Column */}
                              <td className="px-6 py-4 whitespace-nowrap">
                                <span
                                  className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${submissionStatus.color} ${submissionStatus.textColor}`}
                                >
                                  {submissionStatus.status}
                                </span>
                              </td>
                              {/* Task Score Column (Admin only) */}
                              {userRole === "admin" && (
                              <td className="px-6 py-4 whitespace-nowrap">
                                <div className="text-sm font-semibold">
                                  {(() => {
                                    if (matchingTask) {
                                      const scoreDetails = calculateTaskScore(matchingTask, historyData);
                                      return (
                                        <div className="flex flex-col text-xs space-y-0.5 border border-purple-50 p-1.5 rounded bg-purple-50/10">
                                          <span className="font-bold text-green-600">
                                            Score: {scoreDetails.score} Pts
                                          </span>
                                          <span className="text-gray-600 font-medium">
                                            Rating Base: {scoreDetails.baseScore} Pts
                                          </span>
                                          {scoreDetails.completionReward > 0 && (
                                            <span className="text-green-600 font-medium">
                                              Task Value: +{scoreDetails.completionReward} Pts
                                            </span>
                                          )}
                                          {scoreDetails.penalty > 0 && (
                                            <span className="text-red-500 font-bold">
                                              Total Penalty: -{scoreDetails.penalty} Pts
                                            </span>
                                          )}
                                          {scoreDetails.extensionPenalty > 0 && (
                                            <span className="text-red-500 font-medium pl-2">
                                              Ext Penalty: -{scoreDetails.extensionPenalty} Pts (Ext: {scoreDetails.extensionCount})
                                            </span>
                                          )}
                                          {scoreDetails.delayPenalty > 0 && (
                                            <span className="text-red-500 font-medium pl-2">
                                              Delay Penalty: -{scoreDetails.delayPenalty} Pts (Delay: {scoreDetails.delayDays}d)
                                            </span>
                                          )}
                                          {scoreDetails.mainScorePenalty > 0 && (
                                            <span className="text-rose-600 font-bold mt-1 bg-rose-50 px-1 rounded text-center">
                                              Main Score Cut: -{scoreDetails.mainScorePenalty} Pts
                                            </span>
                                          )}
                                        </div>
                                      );
                                    }
                                    return <span className="text-gray-400">-</span>;
                                  })()}
                                </div>
                              </td>
                              )}
                              {/* Admin Select Checkbox */}
                              {userRole === "admin" && (
                                <td className="px-3 py-4 w-12">
                                  <div className="flex flex-col items-center">
                                    <input
                                      type="checkbox"
                                      className={`h-4 w-4 rounded border-gray-300 ${isAdminDone
                                        ? "text-green-600 bg-green-100"
                                        : "text-green-600 focus:ring-green-500"
                                        }`}
                                      checked={isAdminDone || isSelected}
                                      disabled={isAdminDone}
                                      onChange={() => {
                                        if (!isAdminDone) {
                                          setSelectedHistoryItems((prev) =>
                                            isSelected
                                              ? prev.filter(
                                                (item) =>
                                                  item._id !== history._id
                                              )
                                              : [...prev, history]
                                          );
                                        }
                                      }}
                                    />
                                    <span
                                      className={`text-xs mt-1 text-center break-words ${isAdminDone
                                        ? "text-green-600"
                                        : "text-gray-400"
                                        }`}
                                    >
                                      {isAdminDone ? "Done" : "Mark Done"}
                                    </span>
                                  </div>
                                </td>
                              )}
                              <td className="px-6 py-4 whitespace-nowrap">
                                <div className="text-sm font-medium text-gray-900">
                                  {formatDateForDisplay(history["col0"]) || "—"}
                                </div>
                              </td>
                              <td className="px-6 py-4 whitespace-nowrap">
                                <div className="text-sm text-gray-900">
                                  {history["col1"] || "—"}
                                </div>
                              </td>
                              <td className="px-6 py-4 min-w-[250px]">
                                <div
                                  className="text-sm text-gray-900 max-w-md whitespace-normal break-words"
                                  title={history["col8"]}
                                >
                                  {history["col8"] || "—"}
                                </div>
                              </td>
                              <td className="px-6 py-4 bg-purple-50 min-w-[200px]">
                                {editingRemarks[history._id] ? (
                                  <input
                                    type="text"
                                    defaultValue={history["col4"] || ""}
                                    onChange={(e) =>
                                      setTempRemarks((prev) => ({
                                        ...prev,
                                        [history._id]: e.target.value,
                                      }))
                                    }
                                    className="border rounded-md px-2 py-1 w-full text-sm"
                                    autoFocus
                                  />
                                ) : (
                                  <span className="text-sm text-gray-900 max-w-md whitespace-normal break-words">
                                    {history["col4"] || "—"}
                                  </span>
                                )}
                              </td>
                              <td className="px-6 py-4 whitespace-nowrap">
                                <span
                                  className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${history["col2"] === "Done"
                                    ? "bg-green-100 text-green-800"
                                    : history["col2"] === "Extend date"
                                      ? "bg-yellow-100 text-yellow-800"
                                      : "bg-gray-100 text-gray-800"
                                    }`}
                                >
                                  {history["col2"] || "—"}
                                </span>
                              </td>
                              <td className="px-6 py-4 whitespace-nowrap">
                                <div className="text-sm text-gray-900">
                                  {formatDateForDisplay(history["col3"]) || "—"}
                                </div>
                              </td>
                              {/* <td className="px-6 py-4 bg-purple-50 min-w-[200px]">
                              <div
                                className="text-sm text-gray-900 max-w-md whitespace-normal break-words"
                                title={history["col4"]}
                              >
                                {history["col4"] || "—"}
                              </div>
                            </td> */}

                              <td className="px-6 py-4 whitespace-nowrap">
                                {history["col5"] ? (
                                  <a
                                    href={history["col5"]}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-blue-600 hover:text-blue-800 underline flex items-center"
                                  >
                                    <img
                                      src={
                                        getGoogleDriveThumbnailUrl(
                                          history["col5"] ||
                                          "/api/placeholder/32/32"
                                        )
                                      }
                                      alt="Attachment"
                                      className="h-8 w-8 object-cover rounded-md mr-2"
                                    />
                                    View
                                  </a>
                                ) : (
                                  <span className="text-gray-400">
                                    No attachment
                                  </span>
                                )}
                              </td>
                              {userRole === "admin" && (
                                <td className="px-6 py-4 whitespace-nowrap">
                                  <div className="text-sm text-gray-900">
                                    {history["col7"] || "—"}
                                  </div>
                                </td>
                              )}
                              <td className="px-6 py-4 whitespace-nowrap">
                                <div className="text-sm text-gray-900">
                                  {history["col9"] || "—"}
                                </div>
                              </td>
                              {userRole === "admin" && (
                                <td className="px-6 py-4 bg-gray-50 min-w-[140px]">
                                  {isAdminDone ? (
                                    <div className="text-sm text-gray-900 break-words">
                                      <div className="flex items-center">
                                        <div className="h-4 w-4 rounded border-gray-300 text-green-600 bg-green-100 mr-2 flex items-center justify-center">
                                          <span className="text-xs text-green-600">
                                            ✓
                                          </span>
                                        </div>
                                        <div className="flex flex-col">
                                          <div className="font-medium text-green-700 text-sm">
                                            Done
                                          </div>
                                        </div>
                                      </div>
                                    </div>
                                  ) : (
                                    <div className="flex items-center text-gray-400 text-sm">
                                      <div className="h-4 w-4 rounded border-gray-300 mr-2"></div>
                                      <span>Pending</span>
                                    </div>
                                  )}
                                </td>
                              )}
                            </tr>
                          );
                        })
                      ) : (
                        <tr>
                          <td
                            colSpan={20}
                            className="px-6 py-4 text-center text-gray-500"
                          >
                            {searchTerm || startDate || endDate
                              ? "No historical records matching your filters"
                              : "No completed records found"}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Pagination Bar for History Tasks */}
                <div className="bg-white border-t border-purple-100 px-4 py-3 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-xs">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600">
                    <span>
                      Showing <strong className="text-purple-700">{filteredHistoryData.length > 0 ? (currentHistoryPage - 1) * pageSize + 1 : 0}</strong> to{" "}
                      <strong className="text-purple-700">{Math.min(currentHistoryPage * pageSize, filteredHistoryData.length)}</strong> of{" "}
                      <strong className="text-purple-700">{filteredHistoryData.length}</strong> history records
                    </span>
                    <span className="text-gray-300">|</span>
                    <span className="flex items-center gap-1.5">
                      <span>Per page:</span>
                      <select
                        value={pageSize}
                        onChange={(e) => {
                          setPageSize(Number(e.target.value));
                          setCurrentHistoryPage(1);
                        }}
                        className="border border-purple-200 rounded px-1.5 py-0.5 text-xs font-semibold text-purple-900 bg-purple-50/50 focus:outline-none focus:ring-1 focus:ring-purple-400"
                      >
                        <option value={25}>25</option>
                        <option value={50}>50</option>
                        <option value={100}>100</option>
                        <option value={99999}>All</option>
                      </select>
                    </span>
                  </div>

                  {totalHistoryPages > 1 && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={currentHistoryPage <= 1}
                        onClick={() => setCurrentHistoryPage((p) => Math.max(1, p - 1))}
                        className="px-2.5 py-1 text-xs font-semibold rounded border border-purple-200 text-purple-700 hover:bg-purple-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                      >
                        Prev
                      </button>
                      <div className="flex items-center gap-1 px-1">
                        {Array.from({ length: Math.min(5, totalHistoryPages) }, (_, i) => {
                          let pageNum;
                          if (totalHistoryPages <= 5) {
                            pageNum = i + 1;
                          } else if (currentHistoryPage <= 3) {
                            pageNum = i + 1;
                          } else if (currentHistoryPage >= totalHistoryPages - 2) {
                            pageNum = totalHistoryPages - 4 + i;
                          } else {
                            pageNum = currentHistoryPage - 2 + i;
                          }
                          return (
                            <button
                              key={pageNum}
                              type="button"
                              onClick={() => setCurrentHistoryPage(pageNum)}
                              className={`min-w-[28px] h-7 px-1.5 text-xs font-bold rounded transition-colors ${
                                currentHistoryPage === pageNum
                                  ? "bg-purple-600 text-white shadow-sm"
                                  : "text-purple-700 hover:bg-purple-50 border border-purple-200"
                              }`}
                            >
                              {pageNum}
                            </button>
                          );
                        })}
                      </div>
                      <button
                        type="button"
                        disabled={currentHistoryPage >= totalHistoryPages}
                        onClick={() => setCurrentHistoryPage((p) => Math.min(totalHistoryPages, p + 1))}
                        className="px-2.5 py-1 text-xs font-semibold rounded border border-purple-200 text-purple-700 hover:bg-purple-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                      >
                        Next
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : (
            <>
              {/* Mobile Card View */}
              <div className="block md:hidden space-y-4 px-4 py-4">
                {paginatedAccountData.length > 0 ? (
                  paginatedAccountData.map((account) => {
                    const isSelected = selectedItems.has(account._id);
                    const taskId = account["col1"];
                    const histRecord = historyMapByTaskId.get(String(taskId !== undefined && taskId !== null ? taskId : "").trim());
                    const taskHistoryEntries = histRecord ? histRecord.entries : [];
                    let extensionCount = histRecord ? histRecord.extensionCount : 0;
                    const isSheetExt = (account["col16"] && String(account["col16"]).trim() !== "") ||
                      (account["col10"] && account["col6"] && String(account["col10"]).trim() !== String(account["col6"]).trim()) ||
                      (account["col13"] && String(account["col13"]).toLowerCase().includes("extend"));
                    if (isSheetExt && extensionCount === 0) {
                      extensionCount = 1;
                    }
                    return (
                      <div
                        key={account._id}
                        className={`bg-white rounded-lg shadow-sm border ${isSelected ? "border-purple-500" : "border-gray-200"
                          } ${isTaskDisabled(account["col20"], userRole)
                            ? "opacity-50 bg-gray-50"
                            : ""
                          }`}
                      >
                        <div className="p-4 space-y-3">
                          <div className="flex items-start justify-between">
                            <div className="flex items-center space-x-3">
                              <input
                                type="checkbox"
                                className="h-4 w-4 rounded border-gray-300 text-purple-600 focus:ring-purple-500"
                                checked={isSelected}
                                onChange={(e) => handleCheckboxClick(e, account._id)}
                                disabled={isTaskDisabled(account["col20"], userRole)}
                              />
                              <div className="flex flex-col">
                                <span className={`px-2 py-1 text-xs font-semibold rounded-full ${getStatusColor(account["col20"])}`}>
                                  {account["col20"] || "—"}
                                </span>
                                <span className="text-xs text-gray-500 mt-1">ID: {account["col1"] || "—"}</span>
                              </div>
                            </div>
                            <div className="text-sm text-gray-600">{formatDateForDisplay(account["col6"]) || "—"}</div>
                          </div>

                          <div>
                            <div className="text-sm text-gray-900 font-medium">{account["col5"] || "—"}</div>
                            <div className="text-xs text-gray-500 mt-1">Given By: {account["col3"] || "—"} • Name: {account["col4"] || "—"}</div>
                          </div>

                          <div className="grid grid-cols-2 gap-3">
                            <div>
                              <div className="text-xs text-gray-500">Old Deadline</div>
                              <div className="text-sm text-gray-900">{formatDateForDisplay(account["col6"])}</div>
                            </div>
                            <div>
                              <div className="text-xs text-gray-500">New Deadline</div>
                              <div className="text-sm font-semibold text-purple-700">
                                {formatDateForDisplay(account["col16"] || account["col10"])}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center justify-between pt-1">
                            <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold ${extensionCount > 0 ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-600'}`}>
                              {extensionCount > 0 ? `Extended: ${extensionCount}x` : 'Extended: 0'}
                            </span>
                            <button
                              type="button"
                              onClick={() => setExtensionModal({
                                isOpen: true,
                                task: account,
                                historyEntries: taskHistoryEntries
                              })}
                              className="text-[10px] text-purple-700 hover:text-purple-900 font-bold underline bg-purple-50 hover:bg-purple-100 px-2 py-0.5 rounded transition-colors flex items-center gap-1 cursor-pointer"
                            >
                              📅 See More
                            </button>
                          </div>

                          {isSelected && (
                            <div className="pt-2 border-t border-gray-100 space-y-3">
                              <div>
                                <label className="text-xs text-gray-500">Remarks</label>
                                <input
                                  type="text"
                                  placeholder="Enter remarks"
                                  disabled={isTaskDisabled(account["col20"], userRole)}
                                  value={remarksData[account._id] || ""}
                                  onChange={(e) =>
                                    setRemarksData((prev) => ({ ...prev, [account._id]: e.target.value }))
                                  }
                                  className="mt-1 block w-full border rounded-md px-2 py-1 text-sm border-gray-300 disabled:bg-gray-100"
                                />
                              </div>

                              <div>
                                <label className="text-xs text-gray-500">Status</label>
                                <select
                                  disabled={isTaskDisabled(account["col20"], userRole)}
                                  value={statusData[account._id] || ""}
                                  onChange={(e) => handleStatusChange(account._id, e.target.value)}
                                  className="mt-1 block w-full border rounded-md px-2 py-1 text-sm border-gray-300 disabled:bg-gray-100"
                                >
                                  <option value="">Select</option>
                                  <option value="Done">Done</option>
                                  <option value="Extend date">Extend date</option>
                                </select>
                              </div>

                              {statusData[account._id] === "Extend date" && (
                                <div>
                                  <label className="text-xs text-gray-500">Next Target Date</label>
                                  <input
                                    type="date"
                                    disabled={isTaskDisabled(account["col20"], userRole)}
                                    value={toInputDateFormat(nextTargetDate[account._id])}
                                    onChange={(e) => handleNextTargetDateChange(account._id, e.target.value)}
                                    className="mt-1 block w-full border rounded-md px-2 py-1 text-sm border-gray-300 disabled:bg-gray-100"
                                  />
                                </div>
                              )}
                            </div>
                          )}

                          <div className="pt-2 border-t border-gray-100 flex items-center justify-between">
                            <div>
                              {account.image ? (
                                <div className="flex items-center gap-2">
                                  <img src={getGoogleDriveThumbnailUrl(typeof account.image === "string" ? account.image : URL.createObjectURL(account.image))} alt="Receipt" className="h-10 w-10 object-cover rounded-md" />
                                  <div className="text-xs text-gray-600">{account.image instanceof File ? "Ready to upload" : <button className="text-purple-600" onClick={() => window.open(account.image, "_blank")}>View</button>}</div>
                                </div>
                              ) : (
                                <label className={`flex items-center cursor-pointer text-xs text-purple-600 hover:text-purple-800`}>
                                  <Upload className="h-4 w-4 mr-1" />
                                  <span>{account["col9"]?.toUpperCase() === "YES" ? "Required Upload" : "Upload Image"}</span>
                                  <input type="file" className="hidden" accept="image/*" onChange={(e) => handleImageUpload(account._id, e)} disabled={!isSelected || isTaskDisabled(account["col20"], userRole)} />
                                </label>
                              )}
                            </div>
                            <div className="text-xs text-gray-500">{account["col2"] || "—"}</div>
                          </div>
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div className="p-4 text-center text-gray-500">{searchTerm ? "No tasks matching your search" : "No pending tasks found"}</div>
                )}
                {/* Mobile Pagination */}
                {totalPages > 1 && (
                  <div className="flex items-center justify-between pt-2 pb-1 text-xs">
                    <button
                      type="button"
                      disabled={currentPage <= 1}
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                      className="px-3 py-1 bg-white border border-purple-200 text-purple-700 rounded-md font-bold disabled:opacity-40"
                    >
                      Prev
                    </button>
                    <span className="font-semibold text-gray-600">
                      Page {currentPage} of {totalPages} ({filteredAccountData.length} tasks)
                    </span>
                    <button
                      type="button"
                      disabled={currentPage >= totalPages}
                      onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                      className="px-3 py-1 bg-white border border-purple-200 text-purple-700 rounded-md font-bold disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                )}
              </div>

              {/* Desktop Table View */}
              <div className="hidden md:block overflow-x-auto overflow-y-auto h-[calc(100vh-270px)] max-h-[calc(100vh-270px)] table-scrollbar">
                <div className="min-w-full">
                  <table className="min-w-full divide-y divide-gray-200 text-[11px] leading-tight border-collapse">
                    <thead className="bg-slate-100 sticky top-0 z-10 border-b border-gray-300 shadow-sm">
                      <tr>
                        {/* 1. Checkbox */}
                        <th className="px-2 py-2 text-center font-bold text-gray-700 uppercase tracking-wider w-8 whitespace-nowrap">
                          <input
                            type="checkbox"
                            className="h-3.5 w-3.5 rounded border-gray-300 text-purple-600 focus:ring-purple-500"
                            checked={
                              filteredAccountData.filter(
                                (item) => !isTaskDisabled(item["col20"], userRole)
                              ).length > 0 &&
                              filteredAccountData.filter(
                                (item) =>
                                  !isTaskDisabled(item["col20"], userRole) &&
                                  selectedItems.has(item._id)
                              ).length ===
                              filteredAccountData.filter(
                                (item) => !isTaskDisabled(item["col20"], userRole)
                              ).length
                            }
                            onChange={handleSelectAllItems}
                          />
                        </th>
                        {/* 2. Status */}
                        <th className="px-2 py-2 text-center font-bold text-gray-700 uppercase tracking-wider whitespace-nowrap">
                          Status
                        </th>
                        {/* 3. Task ID */}
                        <th className="px-2 py-2 text-center font-bold text-gray-700 uppercase tracking-wider whitespace-nowrap">
                          Task ID
                        </th>
                        {/* 4. Name */}
                        <th className="px-2 py-2 text-left font-bold text-gray-700 uppercase tracking-wider whitespace-nowrap">
                          Name
                        </th>
                        {/* 5. Task Description */}
                        <th className="px-2 py-2 text-left font-bold text-gray-700 uppercase tracking-wider min-w-[180px] max-w-xs">
                          Task Description
                        </th>
                        {/* 6. Task Start Date */}
                        <th className="px-2 py-2 text-center font-bold text-gray-700 uppercase tracking-wider whitespace-nowrap">
                          Task Start Date
                        </th>
                        {/* 7. Extension Count & Date Action (Admin only) */}
                        {userRole === "admin" && (
                          <th className="px-2 py-2 text-center font-bold text-gray-700 uppercase tracking-wider whitespace-nowrap min-w-[130px]">
                            Dates / Extensions
                          </th>
                        )}
                        {/* 8. Task Score (Admin only) */}
                        {userRole === "admin" && (
                          <th className="px-2 py-2 text-left font-bold text-gray-700 uppercase tracking-wider whitespace-nowrap">
                            Task Score
                          </th>
                        )}
                        {/* 9. Department */}
                        <th className="px-2 py-2 text-left font-bold text-gray-700 uppercase tracking-wider whitespace-nowrap">
                          Department
                        </th>
                        {/* 10. Remarks */}
                        <th className="px-2 py-2 text-left font-bold text-gray-700 uppercase tracking-wider min-w-[130px]">
                          Remarks
                        </th>
                        {/* 11. Given By */}
                        <th className="px-2 py-2 text-left font-bold text-gray-700 uppercase tracking-wider whitespace-nowrap">
                          Given By
                        </th>
                        {/* 12. Old Deadline Date */}
                        <th className="px-2 py-2 text-center font-bold text-gray-700 uppercase tracking-wider whitespace-nowrap">
                          Old Deadline Date
                        </th>
                        {/* 13. New Deadline Date */}
                        <th className="px-2 py-2 text-center font-bold text-gray-700 uppercase tracking-wider whitespace-nowrap">
                          New Deadline Date
                        </th>
                        {/* 14. Action Status */}
                        <th className="px-2 py-2 text-center font-bold text-gray-700 uppercase tracking-wider min-w-[100px]">
                          Status
                        </th>
                        {/* 15. Next Target Date */}
                        <th className="px-2 py-2 text-center font-bold text-gray-700 uppercase tracking-wider min-w-[120px]">
                          Next Target Date
                        </th>
                        {/* 16. Upload Image */}
                        <th className="px-2 py-2 text-center font-bold text-gray-700 uppercase tracking-wider min-w-[110px]">
                          Upload Image
                        </th>
                      </tr>
                    </thead>
                    {loading && (
                      <tbody>
                        <tr>
                          <td colSpan="16" className="text-center py-2.5 bg-blue-50 border-t border-blue-200">
                            <div className="flex items-center justify-center gap-2">
                              <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-500"></div>
                              <span className="text-blue-600 text-xs">Loading data...</span>
                            </div>
                          </td>
                        </tr>
                      </tbody>
                    )}
                    <tbody className="bg-white divide-y divide-gray-200">
                      {paginatedAccountData.length > 0 ? (
                        paginatedAccountData.map((account) => {
                          const isSelected = selectedItems.has(account._id);
                          const rowColorClass = getRowColor(account["col17"]);
                          const taskId = account["col1"];

                          // Find all extension & completion history records for this task (O(1) Map lookup)
                          const histRecord = historyMapByTaskId.get(String(taskId !== undefined && taskId !== null ? taskId : "").trim());
                          const taskHistoryEntries = histRecord ? histRecord.entries : [];
                          let extensionCount = histRecord ? histRecord.extensionCount : 0;
                          const isSheetExt = (account["col16"] && String(account["col16"]).trim() !== "") ||
                            (account["col10"] && account["col6"] && String(account["col10"]).trim() !== String(account["col6"]).trim()) ||
                            (account["col13"] && String(account["col13"]).toLowerCase().includes("extend"));
                          if (isSheetExt && extensionCount === 0) {
                            extensionCount = 1;
                          }

                          return (
                            <tr
                              key={account._id}
                              className={`${isSelected ? "bg-purple-50" : ""} hover:bg-gray-50/80 transition-colors ${rowColorClass} ${isTaskDisabled(account["col20"], userRole)
                                ? "opacity-50 bg-gray-100 cursor-not-allowed"
                                : ""
                                }`}
                            >
                              {/* 1. Checkbox */}
                              <td className="px-2 py-1.5 text-center whitespace-nowrap">
                                <input
                                  type="checkbox"
                                  className="h-3.5 w-3.5 rounded border-gray-300 text-purple-600 focus:ring-purple-500"
                                  checked={isSelected}
                                  onChange={(e) =>
                                    handleCheckboxClick(e, account._id)
                                  }
                                  disabled={isTaskDisabled(
                                    account["col20"],
                                    userRole
                                  )}
                                />
                              </td>

                              {/* 2. Status Badge */}
                              <td className="px-2 py-1.5 text-center whitespace-nowrap">
                                <span
                                  className={`inline-flex px-2 py-0.5 text-[10px] font-bold rounded-full ${getStatusColor(
                                    account["col20"]
                                  )}`}
                                >
                                  {account["col20"] || "—"}
                                </span>
                              </td>

                              {/* 3. Task ID */}
                              <td className="px-2 py-1.5 text-center whitespace-nowrap text-gray-900 font-bold">
                                {account["col1"] || "—"}
                              </td>

                              {/* 4. Name */}
                              <td className="px-2 py-1.5 whitespace-nowrap text-gray-900 font-bold">
                                {account["col4"] || "—"}
                              </td>

                              {/* 5. Task Description */}
                              <td className="px-2 py-1.5 min-w-[180px] max-w-xs">
                                <div
                                  className="text-gray-900 font-bold line-clamp-2 leading-relaxed"
                                  title={account["col5"]}
                                >
                                  {account["col5"] || "—"}
                                </div>
                              </td>

                              {/* 6. Task Start Date */}
                              <td className="px-2 py-1.5 text-center whitespace-nowrap text-gray-700 font-medium">
                                {formatDateForDisplay(account["col6"]) || "—"}
                              </td>

                              {/* 7. Extension Count & Date Action (Admin only) */}
                              {userRole === "admin" && (
                              <td className="px-2 py-1.5 text-center whitespace-nowrap min-w-[130px]">
                                <div className="inline-flex flex-col items-center gap-1">
                                  <span className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold ${extensionCount > 0 ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-600'
                                    }`}>
                                    {extensionCount > 0 ? `Extended: ${extensionCount}x` : 'Extended: 0'}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setExtensionModal({
                                      isOpen: true,
                                      task: account,
                                      historyEntries: taskHistoryEntries
                                    })}
                                    className="text-[10px] text-purple-700 hover:text-purple-900 font-bold underline bg-purple-50 hover:bg-purple-100 px-2 py-0.5 rounded transition-colors flex items-center gap-1"
                                    title="View all date changes and details"
                                  >
                                    📅 See More
                                  </button>
                                </div>
                              </td>
                              )}

                              {/* 8. Task Score (Admin only) */}
                              {userRole === "admin" && (
                              <td className="px-2 py-1.5 whitespace-nowrap">
                                {(() => {
                                  const scoreDetails = calculateTaskScore(account, historyData);
                                  return (
                                    <div className="flex flex-col text-[10px] space-y-0.5 border border-purple-100 p-1 rounded bg-purple-50/20 max-w-[150px]">
                                      <span className="font-bold text-green-700">
                                        Score: {scoreDetails.score} Pts
                                      </span>
                                      <span className="text-gray-500 font-medium">
                                        Rating Base: {scoreDetails.baseScore} Pts
                                      </span>
                                      {scoreDetails.completionReward > 0 && (
                                        <span className="text-green-600 font-medium">
                                          Reward: +{scoreDetails.completionReward} Pts
                                        </span>
                                      )}
                                      {scoreDetails.penalty > 0 && (
                                        <span className="text-red-500 font-bold">
                                          Total Penalty: -{scoreDetails.penalty} Pts
                                        </span>
                                      )}
                                      {scoreDetails.extensionPenalty > 0 && (
                                        <span className="text-red-500 font-medium pl-1">
                                          Ext Penalty: -{scoreDetails.extensionPenalty} Pts (Ext: {scoreDetails.extensionCount})
                                        </span>
                                      )}
                                      {scoreDetails.delayPenalty > 0 && (
                                        <span className="text-red-500 font-medium pl-1">
                                          Delay Penalty: -{scoreDetails.delayPenalty} Pts (Delay: {scoreDetails.delayDays}d)
                                        </span>
                                      )}
                                      {scoreDetails.mainScorePenalty > 0 && (
                                        <span className="text-rose-600 font-bold bg-rose-50 px-1 rounded text-center">
                                          Main Score Cut: -{scoreDetails.mainScorePenalty} Pts
                                        </span>
                                      )}
                                    </div>
                                  );
                                })()}
                              </td>
                              )}

                              {/* 9. Department */}
                              <td className="px-2 py-1.5 whitespace-nowrap text-gray-700 font-semibold uppercase">
                                {account["col2"] || "—"}
                              </td>

                              {/* 10. Remarks */}
                              <td className="px-2 py-1.5 min-w-[130px]">
                                <input
                                  type="text"
                                  placeholder="Enter remarks"
                                  disabled={
                                    !isSelected ||
                                    isTaskDisabled(account["col20"], userRole)
                                  }
                                  value={remarksData[account._id] || ""}
                                  onChange={(e) =>
                                    setRemarksData((prev) => ({
                                      ...prev,
                                      [account._id]: e.target.value,
                                    }))
                                  }
                                  className="border rounded px-1.5 py-1 text-[11px] w-full border-gray-300 focus:outline-none focus:ring-1 focus:ring-purple-400 disabled:bg-gray-100 disabled:cursor-not-allowed"
                                />
                              </td>

                              {/* 11. Given By */}
                              <td className="px-2 py-1.5 whitespace-nowrap text-gray-700">
                                {account["col3"] || "—"}
                              </td>

                              {/* 12. Old Deadline Date */}
                              <td className="px-2 py-1.5 text-center whitespace-nowrap text-gray-700 font-medium">
                                {formatDateForDisplay(account["col6"]) || "—"}
                              </td>

                              {/* 13. New Deadline Date */}
                              <td className="px-2 py-1.5 text-center whitespace-nowrap font-medium">
                                {(account["col16"] && String(account["col16"]).trim() !== "") || (account["col10"] && account["col6"] && String(account["col10"]).trim() !== String(account["col6"]).trim()) ? (
                                  <span className="inline-block px-1.5 py-0.5 rounded text-[11px] font-bold bg-purple-100 text-purple-800 border border-purple-200">
                                    {formatDateForDisplay(account["col16"] || account["col10"])}
                                  </span>
                                ) : (
                                  <span className="text-gray-700">{formatDateForDisplay(account["col16"] || account["col10"]) || "—"}</span>
                                )}
                              </td>

                              {/* 14. Status (Action Select) */}
                              <td className="px-2 py-1.5 text-center whitespace-nowrap min-w-[100px]">
                                <select
                                  disabled={
                                    !isSelected ||
                                    isTaskDisabled(account["col20"], userRole)
                                  }
                                  value={statusData[account._id] || ""}
                                  onChange={(e) =>
                                    handleStatusChange(account._id, e.target.value)
                                  }
                                  className="border border-gray-300 rounded px-1.5 py-1 text-[11px] w-full font-medium focus:outline-none focus:ring-1 focus:ring-purple-400 disabled:bg-gray-100 disabled:cursor-not-allowed"
                                >
                                  <option value="">Select</option>
                                  <option value="Done">Done</option>
                                  <option value="Extend date">Extend date</option>
                                </select>
                              </td>

                              {/* 15. Next Target Date */}
                              <td className="px-2 py-1.5 text-center whitespace-nowrap min-w-[120px]">
                                <input
                                  type="date"
                                  disabled={
                                    !isSelected ||
                                    statusData[account._id] !== "Extend date" ||
                                    isTaskDisabled(account["col20"], userRole)
                                  }
                                  value={toInputDateFormat(nextTargetDate[account._id])}
                                  onChange={(e) => {
                                    const inputDate = e.target.value;
                                    if (inputDate) {
                                      const [year, month, day] =
                                        inputDate.split("-");
                                      const formattedDate = `${day}/${month}/${year}`;
                                      handleNextTargetDateChange(
                                        account._id,
                                        formattedDate
                                      );
                                    } else {
                                      handleNextTargetDateChange(account._id, "");
                                    }
                                  }}
                                  className="border border-gray-300 rounded px-1.5 py-1 text-[11px] w-full focus:outline-none focus:ring-1 focus:ring-purple-400 disabled:bg-gray-100 disabled:cursor-not-allowed"
                                />
                              </td>

                              {/* 16. Upload Image */}
                              <td className="px-2 py-1.5 text-center whitespace-nowrap min-w-[110px]">
                                {account.image ? (
                                  <div className="flex items-center justify-center gap-1.5">
                                    <img
                                      src={
                                        typeof account.image === "string"
                                          ? getGoogleDriveThumbnailUrl(account.image)
                                          : URL.createObjectURL(account.image)
                                      }
                                      alt="Receipt"
                                      className="h-7 w-7 object-cover rounded border border-gray-200"
                                    />
                                    <div className="flex flex-col text-left">
                                      {account.image instanceof File ? (
                                        <span className="text-[10px] text-green-600 font-bold">
                                          Ready
                                        </span>
                                      ) : (
                                        <button
                                          className="text-[10px] text-purple-600 hover:text-purple-800 underline font-medium"
                                          onClick={() =>
                                            window.open(account.image, "_blank")
                                          }
                                        >
                                          View
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                ) : (
                                  <label
                                    className={`inline-flex items-center justify-center gap-1 cursor-pointer ${account["col9"]?.toUpperCase() === "YES"
                                      ? "text-red-600 font-bold"
                                      : "text-purple-600 font-medium"
                                      } hover:text-purple-800`}
                                  >
                                    <Upload className="h-3.5 w-3.5" />
                                    <span className="text-[11px]">
                                      {account["col9"]?.toUpperCase() === "YES"
                                        ? "Required*"
                                        : "Upload"}
                                    </span>
                                    <input
                                      type="file"
                                      className="hidden"
                                      accept="image/*"
                                      onChange={(e) =>
                                        handleImageUpload(account._id, e)
                                      }
                                      disabled={
                                        !isSelected ||
                                        isTaskDisabled(account["col20"], userRole)
                                      }
                                    />
                                  </label>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      ) : (
                        <tr>
                          <td
                            colSpan={16}
                            className="px-6 py-4 text-center text-gray-500 text-xs"
                          >
                            {searchTerm
                              ? "No tasks matching your search"
                              : "No pending tasks found"}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Pagination Bar for Active Tasks (Desktop) */}
                <div className="bg-white border-t border-purple-100 px-4 py-3 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-xs">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600">
                    <span>
                      Showing <strong className="text-purple-700">{filteredAccountData.length > 0 ? (currentPage - 1) * pageSize + 1 : 0}</strong> to{" "}
                      <strong className="text-purple-700">{Math.min(currentPage * pageSize, filteredAccountData.length)}</strong> of{" "}
                      <strong className="text-purple-700">{filteredAccountData.length}</strong> tasks
                    </span>
                    <span className="text-gray-300">|</span>
                    <span className="flex items-center gap-1.5">
                      <span>Per page:</span>
                      <select
                        value={pageSize}
                        onChange={(e) => {
                          setPageSize(Number(e.target.value));
                          setCurrentPage(1);
                        }}
                        className="border border-purple-200 rounded px-1.5 py-0.5 text-xs font-semibold text-purple-900 bg-purple-50/50 focus:outline-none focus:ring-1 focus:ring-purple-400"
                      >
                        <option value={25}>25</option>
                        <option value={50}>50</option>
                        <option value={100}>100</option>
                        <option value={99999}>All</option>
                      </select>
                    </span>
                  </div>

                  {totalPages > 1 && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={currentPage <= 1}
                        onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                        className="px-2.5 py-1 text-xs font-semibold rounded border border-purple-200 text-purple-700 hover:bg-purple-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                      >
                        Prev
                      </button>
                      <div className="flex items-center gap-1 px-1">
                        {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
                          let pageNum;
                          if (totalPages <= 5) {
                            pageNum = i + 1;
                          } else if (currentPage <= 3) {
                            pageNum = i + 1;
                          } else if (currentPage >= totalPages - 2) {
                            pageNum = totalPages - 4 + i;
                          } else {
                            pageNum = currentPage - 2 + i;
                          }
                          return (
                            <button
                              key={pageNum}
                              type="button"
                              onClick={() => setCurrentPage(pageNum)}
                              className={`min-w-[28px] h-7 px-1.5 text-xs font-bold rounded transition-colors ${
                                currentPage === pageNum
                                  ? "bg-purple-600 text-white shadow-sm"
                                  : "text-purple-700 hover:bg-purple-50 border border-purple-200"
                              }`}
                            >
                              {pageNum}
                            </button>
                          );
                        })}
                      </div>
                      <button
                        type="button"
                        disabled={currentPage >= totalPages}
                        onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                        className="px-2.5 py-1 text-xs font-semibold rounded border border-purple-200 text-purple-700 hover:bg-purple-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                      >
                        Next
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
        {/* Task Extension & Date Change History Modal */}
        {extensionModal.isOpen && extensionModal.task && typeof document !== "undefined" && createPortal(
          <div
            className="fixed inset-0 bg-black/60 flex items-center justify-center p-4 animate-fade-in"
            style={{ zIndex: 999999 }}
            onClick={() => setExtensionModal({ isOpen: false, task: null, historyEntries: [] })}
          >
            <div className="bg-white rounded-2xl shadow-2xl max-w-xl w-full max-h-[85vh] flex flex-col overflow-hidden border border-purple-200">
              {/* Modal Header */}
              <div
                style={{ background: "linear-gradient(135deg, #6b21a8 0%, #4338ca 100%)", backgroundColor: "#6b21a8" }}
                className="p-4 text-white flex items-center justify-between shadow-md"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs bg-white/25 text-white px-2.5 py-0.5 rounded-full font-extrabold tracking-wide border border-white/20">
                      #{extensionModal.task["col1"]}
                    </span>
                    <h3 className="text-base font-bold text-white tracking-wide">
                      Task Dates & Extension History
                    </h3>
                  </div>
                  <p className="text-xs text-purple-100 font-medium mt-1 line-clamp-1">
                    {extensionModal.task["col5"]}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setExtensionModal({ isOpen: false, task: null, historyEntries: [] })}
                  className="text-white hover:text-white/80 p-1.5 rounded-full hover:bg-white/10 transition-colors cursor-pointer"
                  title="Close"
                >
                  <X className="h-5 w-5 text-white" />
                </button>
              </div>

              {/* Modal Body */}
              <div className="p-5 overflow-y-auto space-y-4 text-xs">
                {/* Core Task Info Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 bg-purple-50/50 p-3 rounded-xl border border-purple-100">
                  <div>
                    <span className="text-[10px] text-gray-500 font-semibold uppercase">Assigned Staff</span>
                    <p className="font-bold text-gray-900 mt-0.5">{extensionModal.task["col4"] || "—"}</p>
                  </div>
                  <div>
                    <span className="text-[10px] text-gray-500 font-semibold uppercase">Given By</span>
                    <p className="font-medium text-gray-800 mt-0.5">{extensionModal.task["col3"] || "—"}</p>
                  </div>
                  <div>
                    <span className="text-[10px] text-gray-500 font-semibold uppercase">Current Status</span>
                    <p className="font-bold text-purple-700 mt-0.5">{extensionModal.task["col20"] || "—"}</p>
                  </div>
                  <div>
                    <span className="text-[10px] text-gray-500 font-semibold uppercase">Task Start Date</span>
                    <p className="font-bold text-blue-700 mt-0.5">
                      {formatDateForDisplay(extensionModal.task["col0"] || extensionModal.task["col6"]) || "—"}
                    </p>
                  </div>
                  <div>
                    <span className="text-[10px] text-gray-500 font-semibold uppercase">Old Deadline Date</span>
                    <p className="font-bold text-amber-700 mt-0.5">
                      {formatDateForDisplay(extensionModal.task["col6"]) || "—"}
                    </p>
                  </div>
                  <div>
                    <span className="text-[10px] text-gray-500 font-semibold uppercase">New Deadline Date</span>
                    <p className="font-bold text-emerald-700 mt-0.5">
                      {formatDateForDisplay(extensionModal.task["col16"] || extensionModal.task["col10"]) || "—"}
                    </p>
                  </div>
                </div>

                {/* Date Extension / Completion Timeline */}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <h4 className="font-bold text-gray-800 text-xs flex items-center gap-1.5">
                      <span>Timeline of Date Changes & Completions</span>
                      <span className="bg-purple-100 text-purple-700 px-1.5 py-0.5 rounded text-[10px] font-bold">
                        {extensionModal.historyEntries.length} Records
                      </span>
                    </h4>
                  </div>

                  {extensionModal.historyEntries && extensionModal.historyEntries.length > 0 ? (
                    <div className="border border-gray-200 rounded-xl overflow-hidden divide-y divide-gray-100 shadow-sm">
                      {extensionModal.historyEntries.map((entry, idx) => {
                        const actionStatus = entry["col2"] || "—";
                        const isDone = actionStatus.toLowerCase() === "done" || actionStatus.toLowerCase().includes("done");
                        const isExtend = actionStatus.toLowerCase().includes("extend");

                        return (
                          <div key={idx} className="p-3 bg-white hover:bg-gray-50 transition-colors flex items-start gap-3">
                            <span className="text-base mt-0.5">
                              {isDone ? "✅" : isExtend ? "🔄" : "📌"}
                            </span>
                            <div className="flex-1">
                              <div className="flex items-center justify-between">
                                <span className={`font-bold ${isDone ? 'text-green-700' : isExtend ? 'text-amber-700' : 'text-gray-800'
                                  }`}>
                                  Action: {actionStatus}
                                </span>
                                <span className="text-[10px] text-gray-400">
                                  Submitted on: <strong className="text-gray-700">{formatDateForDisplay(entry["col0"]) || "—"}</strong>
                                </span>
                              </div>

                              {entry["col3"] && (
                                <p className="text-[11px] text-gray-700 mt-1">
                                  Target / Next Deadline Date: <strong className="text-purple-700">{formatDateForDisplay(entry["col3"])}</strong>
                                </p>
                              )}

                              {entry["col4"] && (
                                <p className="text-[11px] text-gray-600 mt-0.5 bg-gray-50 p-1.5 rounded border border-gray-100">
                                  Remarks: <span className="italic">"{entry["col4"]}"</span>
                                </p>
                              )}

                              {entry["col7"] && (
                                <p className="text-[10px] text-gray-400 mt-1">
                                  Submitted by: <strong className="text-gray-600">{entry["col7"]}</strong>
                                </p>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    (extensionModal.task["col16"] && String(extensionModal.task["col16"]).trim() !== "") || (extensionModal.task["col10"] && extensionModal.task["col6"] && String(extensionModal.task["col10"]).trim() !== String(extensionModal.task["col6"]).trim()) ? (
                      <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-amber-900">
                        <p className="font-bold text-xs flex items-center gap-1">
                          <span>🔄</span>
                          <span>Deadline Extended in Schedule</span>
                        </p>
                        <p className="text-[11px] text-amber-800 mt-1">
                          Original Deadline: <strong className="font-bold">{formatDateForDisplay(extensionModal.task["col6"]) || "—"}</strong> → Extended Target Date: <strong className="font-bold text-purple-700">{formatDateForDisplay(extensionModal.task["col16"] || extensionModal.task["col10"]) || "—"}</strong>
                        </p>
                        <p className="text-[10px] text-amber-700 mt-0.5">Current Status: {extensionModal.task["col13"] || extensionModal.task["col20"] || "Extend date"}</p>
                      </div>
                    ) : (
                      <div className="p-4 bg-slate-50 border border-dashed border-slate-200 rounded-xl text-center text-slate-500">
                        <p className="font-semibold text-slate-700 text-xs">No past extension or completion records for this task yet.</p>
                        <p className="text-[11px] text-slate-400 mt-1">This task is progressing on its original schedule.</p>
                      </div>
                    )
                  )}
                </div>
              </div>

              {/* Modal Footer */}
              <div className="p-3 bg-gray-50 border-t border-gray-200 flex justify-end">
                <button
                  type="button"
                  onClick={() => setExtensionModal({ isOpen: false, task: null, historyEntries: [] })}
                  className="px-5 py-2 bg-purple-700 hover:bg-purple-800 text-white rounded-lg text-xs font-bold transition-colors shadow-sm cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

        {/* Select-All Block Warning Modal */}
        {showSelectAllWarning && typeof document !== "undefined" && createPortal(
          <div
            className="fixed inset-0 bg-black/60 flex items-center justify-center p-4 animate-fade-in"
            style={{ zIndex: 999999 }}
            onClick={() => setShowSelectAllWarning(false)}
          >
            <div
              className="bg-white rounded-2xl shadow-2xl max-w-sm w-full overflow-hidden border border-gray-100 text-center p-6 relative"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Close Button */}
              <button
                type="button"
                onClick={() => setShowSelectAllWarning(false)}
                className="absolute top-3 right-3 text-gray-400 hover:text-gray-700 w-8 h-8 flex items-center justify-center text-lg font-bold cursor-pointer"
              >
                ✕
              </button>

              <div className="text-4xl my-2 flex items-center justify-center gap-2 select-none">
                <span>✋</span>
                <span>📋</span>
              </div>

              <div className="inline-block px-3 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-800 mb-2">
                Attention Required
              </div>

              <h3 className="text-base font-extrabold text-gray-900 leading-snug">
                Batch Complete Disabled
              </h3>

              <div className="text-xs text-gray-700 mt-3 leading-relaxed bg-gray-50 p-3 rounded-xl border border-gray-100 text-center font-medium">
                Please inspect each task individually and enter the appropriate status and remarks before submission. Bulk completion is disabled to maintain accurate reporting.
              </div>

              <div className="mt-4 flex justify-center">
                <button
                  type="button"
                  onClick={() => setShowSelectAllWarning(false)}
                  className="w-full py-2.5 px-4 bg-purple-700 hover:bg-purple-800 text-white rounded-xl text-sm font-bold shadow transition-colors cursor-pointer"
                >
                  Understood, I will check individually
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

        <ConfirmationModal
          isOpen={confirmationModal.isOpen}
          itemCount={confirmationModal.itemCount}
          onConfirm={confirmMarkDone}
          onCancel={() => setConfirmationModal({ isOpen: false, itemCount: 0 })}
        />
      </div>
    </AdminLayout>
  );
}

export default DelegationDataPage;
