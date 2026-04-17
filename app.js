// ==========================================
// TRẠNG THÁI HỆ THỐNG
// ==========================================
const examState = {
    isExamining: false,
    studentId: '',
    startTime: null,
    endTime: null,
    violations: [], // Mảng lưu trữ nhật ký vi phạm
    violationCount: 0 // Số lần vi phạm nặng bị tính điểm
};

const MAX_VIOLATIONS = 3;

// ==========================================
// DOM ELEMENTS
// ==========================================
const screens = {
    login: document.getElementById('login-screen'),
    quiz: document.getElementById('quiz-screen'),
    result: document.getElementById('result-screen'),
    suspended: document.getElementById('suspended-screen')
};

const btnStart = document.getElementById('btn-start');
const btnSubmit = document.getElementById('btn-submit');
const studentInput = document.getElementById('student-id');
const logsContainer = document.getElementById('cheat-logs');
const warningBanner = document.getElementById('warning-banner');
const warningModal = document.getElementById('warning-modal');
const btnAcknowledge = document.getElementById('btn-acknowledge');

// ==========================================
// HÀM TIỆN ÍCH
// ==========================================
// Helper chuyển đổi định dạng thời gian cho dễ đọc
const formatTime = (date) => {
    if (!date) return '';
    return date.toLocaleTimeString('vi-VN', { hour12: false }) + '.' + String(date.getMilliseconds()).padStart(3, '0');
};

// Hàm chuyển màn hình
const switchScreen = (screenName) => {
    Object.values(screens).forEach(s => {
        if (s) s.classList.remove('active');
    });
    if(screens[screenName]) screens[screenName].classList.add('active');
};

// Hàm cập nhật trạng thái Dashboard nhanh
const updateDashboard = (elId, text, className) => {
    const el = document.getElementById(elId);
    if (el) {
        if (text) el.innerText = text;
        if (className) el.className = className;
    }
};

// Hàm đình chỉ thi (Khóa UI, hiển thị màn hình phạt)
const suspendExam = () => {
    examState.isExamining = false;
    switchScreen('suspended');
    
    // Thoát fullscreen nếu đang bật
    if (document.fullscreenElement) {
        document.exitFullscreen().catch(e => console.log(e));
    }
};

// ==========================================
// LOGIC GHI NHẬN VI PHẠM (ANTI-CHEAT CORE)
// ==========================================
const logViolation = (type, message, isWarningOnly = false) => {
    if (!examState.isExamining) return; // Không log nếu chưa bắt đầu thi hoặc đã nộp bài

    const timestamp = new Date();
    const violation = {
        timestamp: timestamp,
        type: type, // 'TAB_SWITCH' hoặc 'WINDOW_BLUR'
        message: message,
        isWarning: isWarningOnly
    };

    // 1. Lưu vào state
    examState.violations.push(violation);
    
    // 2. Tính toán điểm vi phạm
    if (!isWarningOnly) {
        examState.violationCount++;
        const viStat = document.getElementById('stat-violation');
        if (viStat) viStat.innerText = `${examState.violationCount} / ${MAX_VIOLATIONS}`;
        
        if (examState.violationCount > MAX_VIOLATIONS) {
            suspendExam();
            return; // Đã đình chỉ thi thì không xử lý các modal phía dưới nữa
        }
    }

    // 3. Lưu vào LocalStorage để backup (phòng khi sinh viên F5 tải lại trang để xoá log)
    localStorage.setItem('exam_logs_' + examState.studentId, JSON.stringify(examState.violations));

    // 4. Hiển thị UI cảnh báo
    if(!isWarningOnly) {
        showWarning(message);
    } else {
        warningBanner.classList.remove('hidden');
        document.getElementById('warning-message').innerText = message;
    }

    // 5. Cập nhật bảng log terminal
    updateLogsUI(violation);
    console.warn(`[ANTI-CHEAT] ${type} phát hiện vào lúc ${formatTime(timestamp)}`);
};

const showWarning = (message) => {
    warningBanner.classList.remove('hidden');
    document.getElementById('warning-message').innerText = message;
    warningModal.classList.remove('hidden');
};

const updateLogsUI = (violation) => {
    const li = document.createElement('li');
    li.innerHTML = `<strong>[${formatTime(violation.timestamp)}]</strong> - [${violation.type}]: ${violation.message}`;
    logsContainer.prepend(li);
};

// ==========================================
// SỰ KIỆN: EVENT LISTENERS
// ==========================================

// 1. Xử lý Start & Submit (Tracking Login/Logout)
btnStart.addEventListener('click', () => {
    const id = studentInput.value.trim();
    if (!id) {
        alert("Vui lòng nhập MSSV!");
        return;
    }

    examState.studentId = id;
    examState.startTime = new Date();
    examState.isExamining = true;
    
    // Bước chuẩn bị: Load lại lịch sử vi phạm nếu sinh viên lỡ tay F5
    const oldLogs = localStorage.getItem('exam_logs_' + id);
    if(oldLogs) {
        examState.violations = JSON.parse(oldLogs).map(l => ({...l, timestamp: new Date(l.timestamp)}));
        examState.violations.forEach(v => updateLogsUI(v));
    }

    console.log(`[LOGIN] Sinh viên ${id} bắt đầu làm bài lúc ${formatTime(examState.startTime)}`);

    // Yêu cầu Fullscreen khi bắt đầu thi
    if (document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(err => {
            console.warn(`Lỗi khi mở Fullscreen: ${err.message}`);
            updateDashboard('stat-fullscreen', 'LỖI (TỪ CHỐI)', 'badge text-red');
        });
        updateDashboard('stat-fullscreen', 'ĐANG BẬT', 'badge text-green');
    }

    // [Bảo mật] Kiểm tra phần cứng (Hardware Telemetry / VM Target)
    const ram = navigator.deviceMemory || 'N/A';
    const cpu = navigator.hardwareConcurrency || 'N/A';
    let isVmSuspected = false;
    
    if (typeof ram === 'number' && typeof cpu === 'number') {
        if (ram <= 4 && cpu <= 2) isVmSuspected = true;
        updateDashboard('stat-hw', `${ram}GB RAM, ${cpu} Cores`, isVmSuspected ? 'badge text-yellow' : 'badge text-gray');
    } else {
        updateDashboard('stat-hw', 'Không xác định API', 'badge text-gray');
    }

    // Kiểm tra cấu hình đa màn hình (Screen API)
    if ('isExtended' in window.screen) {
        if (window.screen.isExtended) {
            updateDashboard('stat-screen', 'CẢNH BÁO: ĐA MÀN HÌNH', 'badge text-red');
            logViolation('MULTI_MONITOR', 'Phát hiện hệ thống có kết nối màn hình phụ!', true);
        } else {
            updateDashboard('stat-screen', '1 MÀN HÌNH', 'badge text-green');
        }
    } else {
        updateDashboard('stat-screen', 'Không hỗ trợ API', 'badge text-gray');
    }

    switchScreen('quiz');
    
    // Khởi động DevTools Sniffer
    startDevToolsSniffer();
});

// Xử lý nộp bài
btnSubmit.addEventListener('click', () => {
    if (!confirm('Bạn có chắc chắn muốn nộp bài?')) return;
    
    examState.endTime = new Date();
    examState.isExamining = false;
    
    console.log(`[LOGOUT] Sinh viên ${examState.studentId} nộp bài lúc ${formatTime(examState.endTime)}`);
    
    // Tổng hợp report cuối cùng
    const reportHtml = `
        <p><strong>MSSV:</strong> ${examState.studentId}</p>
        <p><strong>Bắt đầu chạy lúc:</strong> ${formatTime(examState.startTime)}</p>
        <p><strong>Nộp bài lúc:</strong> ${formatTime(examState.endTime)}</p>
        <h3 style="color: red;">Cảnh báo: Phát hiện ${examState.violations.length} lần vi phạm!</h3>
        <p>Hệ thống đã lưu lại dữ liệu và sẽ được hội đồng thi xem xét.</p>
    `;
    
    document.getElementById('final-logs').innerHTML = reportHtml;
    switchScreen('result');

    // Thoát Fullscreen sau khi nộp bài
    if (document.fullscreenElement) {
        document.exitFullscreen().catch(err => console.warn(err));
    }

    // Có thể chọn xoá log hoặc giữ log tuỳ hệ thống, ở đây xoá cục bộ sau khi nộp xong.
    localStorage.removeItem('exam_logs_' + examState.studentId);
});

// UI Tương tác tắt hộp thoại Modal
btnAcknowledge.addEventListener('click', () => {
    warningModal.classList.add('hidden');
});
document.getElementById('close-modal').addEventListener('click', () => {
    warningModal.classList.add('hidden');
});

// ==========================================
// 🚀 TÍNH NĂNG CHỐNG GIAN LẬN CỐT LÕI
// ==========================================

// 2. Bắt lỗi chuyển Tab (Page Visibility API)
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
        updateDashboard('stat-tab', 'BỊ ẨN', 'badge text-red');
        logViolation('TAB_SWITCH', 'Hành vi chuyển sang thẻ tab khác đã bị ghi nhận.', false);
    } else {
        updateDashboard('stat-tab', 'ĐANG MỞ', 'badge text-green');
    }
});

// 3. Bắt lỗi rời khỏi màn hình (Window Blur) tích hợp Debounce
let blurTimer = null;
window.addEventListener('blur', () => {
    if (!examState.isExamining) return;
    updateDashboard('stat-tab', 'MẤT TIÊU ĐIỂM', 'badge text-yellow');
    
    // Hẹn giờ 400ms mới log lỗi, chống trùng lặp với visibilitychange
    blurTimer = setTimeout(() => {
        logViolation('WINDOW_BLUR', 'Phát hiện click chuột rời khỏi cửa sổ hệ thống thi.', false);
    }, 400);
});

// Resets
window.addEventListener('focus', () => {
    if (blurTimer) {
        clearTimeout(blurTimer);
        blurTimer = null;
    }
    if (examState.isExamining) {
        updateDashboard('stat-tab', 'ĐANG MỞ', 'badge text-green');
    }
    setTimeout(() => {
        warningBanner.classList.add('hidden');
    }, 5000);
});

// ==========================================
// TÍNH NĂNG KHÓA MÔI TRƯỜNG VÀ PHÍM TẮT
// ==========================================

// 4. Sự kiện Fullscreen
document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && examState.isExamining) {
        updateDashboard('stat-fullscreen', 'BI TẮT LỖI', 'badge text-red');
        logViolation('FULLSCREEN_EXIT', 'Phát hiện thoát chế độ toàn màn hình (ấn Esc).', false);
    } else if (document.fullscreenElement) {
        updateDashboard('stat-fullscreen', 'ĐANG BẬT', 'badge text-green');
    }
});

// Phân tích ranh giới động lực chuột (Mouse Boundary)
document.body.addEventListener('mouseleave', () => {
    if (examState.isExamining) {
        // Tham số thứ 3 (true) nghĩa là chỉ cảnh báo, ko tính thành 1 violation point
        logViolation('MOUSE_OUT', 'Cảnh báo biên: Con trỏ chuột đã đi ra khỏi khung hình.', true); 
    }
});

// 5. Ngăn chặn Copy, Cut, Paste (Clipboard API)
['copy', 'cut', 'paste'].forEach(eventName => {
    document.addEventListener(eventName, (e) => {
        if (examState.isExamining) {
            e.preventDefault();
            // Ghi đè vào khay nhớ tạm để chắc chắn không copy được gì
            if (eventName === 'copy' && navigator.clipboard) {
                navigator.clipboard.writeText("");
            }
            logViolation('CLIPBOARD_ACTION', `Hành vi ${eventName} không được phép.`, false);
        }
    });
});

// 6. Chặn Context Menu (chuột phải)
document.addEventListener('contextmenu', (e) => {
    if (examState.isExamining) {
        e.preventDefault();
        logViolation('CONTEXT_MENU', 'Chuột phải bị vô hiệu hóa trong lúc thi.', false);
    }
});

// 7. Vô hiệu hóa phím tắt hệ thống (Shortcuts)
document.addEventListener('keydown', (e) => {
    if (!examState.isExamining) return;
    
    // Chặn phím chức năng F1-F12
    if (e.key >= 'F1' && e.key <= 'F12') {
        e.preventDefault();
        logViolation('KEY_SHORTCUT', `Hành vi dùng phím tắt ${e.key} bị vô hiệu hóa.`, true);
        return;
    }
    
    // Chặn Ctrl/Meta/Alt kết hợp các phím sao chép, lưu, in (C, V, X, S, P)
    if (e.ctrlKey || e.metaKey || e.altKey) {
        const blKeys = ['c', 'v', 'x', 's', 'p'];
        if (blKeys.includes(e.key.toLowerCase())) {
            e.preventDefault();
            logViolation('KEY_SHORTCUT', `Hành vi dùng tổ hợp phím bị cấm.`, false);
        }
    }
});

// ==========================================
// TẤN CÔNG DEVTOOLS (TIMING ATTACK)
// ==========================================
let devToolsTimer = null;
const startDevToolsSniffer = () => {
    if(devToolsTimer) clearInterval(devToolsTimer);
    
    // Vòng lặp chạy mỗi 1000ms (1 giây)
    devToolsTimer = setInterval(() => {
        if (!examState.isExamining) return;
        
        const start = performance.now();
        // Điểm ngắt mặc định của JS. Nếu devtools mở, nó sẽ dừng băng luồng chính tại đây.
        debugger; 
        const end = performance.now();
        
        // Nếu chênh lệch > 100ms, nghĩa là debugger đã phải tốn thời gian dừng máy
        if (end - start > 100) {
            logViolation('DEVTOOLS_DETECTED', 'LỖI NGHIÊM TRỌNG: Phát hiện mở công cụ mã nguồn (DevTools).', false);
        }
    }, 1000);
};
