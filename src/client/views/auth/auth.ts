/**
 * auth.ts - Logic xử lý giao diện Xác thực game Tiến Lên Miền Nam
 * Phong cách: Bàn đánh bài làm mờ bokeh & Bộ sưu tập Avatar đa dạng
 * Chuẩn: UI/UX Pro Max (Không Emoji, Micro-interactions 200-300ms, Focus rings, Shake error)
 */

interface ElectronWindowAPI {
  minimize: () => Promise<void>;
  maximize: () => Promise<void>;
  close: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
}

interface ElectronAuthState {
  user: { id: string; email?: string; user_metadata?: { username?: string; avatar_url?: string } } | null;
  session: { access_token: string } | null;
  profile: { id: string; username: string; avatarUrl: string | null } | null;
  isAuthenticated: boolean;
  isLoading: boolean;
}

interface ElectronAuthAPI {
  login: (input: any) => Promise<any>;
  register: (input: any) => Promise<any>;
  forgotPassword: (input: any) => Promise<any>;
  resetPassword: (input: any) => Promise<any>;
  logout: () => Promise<any>;
  createRoom: (name: string, maxPlayers: number) => Promise<{
    id: string;
    roomCode: string;
    name: string;
    maxPlayers: number;
  }>;
  listMyRooms: () => Promise<Array<{
    id: string;
    roomCode: string;
    name?: string | null;
    hostId: string;
    maxPlayers: number;
    status: string;
    playerCount: number;
    isMember: boolean;
  }>>;
  listMyHistory: () => Promise<Array<{
    id: string;
    roomCode: string;
    roomName: string | null;
    mode: string;
    maxPlayers: number;
    status: string;
    createdAt: string;
    startedAt: string | null;
    endedAt: string | null;
    resultStatus: string;
    placement: number | null;
    pointsEarned: number;
  }>>;
  getLeaderboard: (
    period?: 'week' | 'month' | 'all',
    limit?: number,
    offset?: number
  ) => Promise<{
    period: 'week' | 'month' | 'all';
    season: string;
    entries: Array<{
      rank: number;
      playerId: string;
      username: string;
      avatarUrl: string | null;
      matchesPlayed: number;
      matchesWon: number;
      winRate: number;
      totalPoints: number;
    }>;
    me: {
      rank: number;
      playerId: string;
      username: string;
      avatarUrl: string | null;
      matchesPlayed: number;
      matchesWon: number;
      winRate: number;
      totalPoints: number;
    } | null;
  }>;
  joinGameRoom: (roomCode: string) => Promise<{ success: boolean; message?: string; room?: Record<string, unknown> }>;
  updateGameToken: (accessToken: string) => Promise<void>;
  setGameReady: (isReady: boolean) => Promise<Record<string, unknown>>;
  startGame: () => Promise<Record<string, unknown>>;
  kickGamePlayer: (playerId: string) => Promise<Record<string, unknown>>;
  sendRoomChatMessage: (message: string) => Promise<Record<string, unknown>>;
  playCards: (cards: number[]) => Promise<Record<string, unknown>>;
  passTurn: () => Promise<Record<string, unknown>>;
  leaveGameRoom: () => Promise<void>;
  onGameEvent: (callback: (event: { opcode: number; payload: Record<string, unknown> }) => void) => () => void;
  getState: () => ElectronAuthState;
  subscribe: (callback: (state: ElectronAuthState) => void) => () => void;
}

declare global {
  interface Window {
    electronWindow?: ElectronWindowAPI;
    electronAuth?: ElectronAuthAPI;
  }
}

interface AvatarPreset {
  name: string;
  url: string;
}

const AVATAR_PRESETS: AvatarPreset[] = [
  { name: 'Thần Bài Nhí', url: '../../assets/avatars/avatar_chibi_boy.jpg' },
  { name: 'Nữ Hoàng Áo Dài', url: '../../assets/avatars/avatar_chibi_girl.jpg' },
  { name: 'Mèo Thần Tài Á Bích', url: '../../assets/avatars/avatar_lucky_cat.jpg' },
  { name: 'Hiệp Sĩ Á Bích', url: '../../assets/avatars/avatar_chibi_ace.jpg' },
  { name: 'Robot Bài Thủ', url: 'https://api.dicebear.com/7.x/bottts/svg?seed=CyberAce' },
  { name: 'Vua Điện Tử', url: 'https://api.dicebear.com/7.x/bottts/svg?seed=KingCard' },
  { name: 'Phượng Hoàng Lửa', url: 'https://api.dicebear.com/7.x/bottts/svg?seed=PhoenixVIP' },
  { name: 'Long Thần Tài', url: 'https://api.dicebear.com/7.x/bottts/svg?seed=DragonGold' }
];

document.addEventListener('DOMContentLoaded', () => {
  // 1. Tham chiếu các phần tử DOM
  const btnMinimize = document.getElementById('btnMinimize') as HTMLButtonElement;
  const btnMaximize = document.getElementById('btnMaximize') as HTMLButtonElement;
  const btnClose = document.getElementById('btnClose') as HTMLButtonElement;

  const mainCard = document.getElementById('mainCard') as HTMLDivElement;
  const tabLogin = document.getElementById('tabLogin') as HTMLButtonElement;
  const tabRegister = document.getElementById('tabRegister') as HTMLButtonElement;
  const switchAuthBtn = document.getElementById('switchAuthBtn') as HTMLSpanElement;

  const btnPrevAvatar = document.getElementById('btnPrevAvatar') as HTMLButtonElement;
  const btnNextAvatar = document.getElementById('btnNextAvatar') as HTMLButtonElement;
  const avatarWrapper = document.getElementById('avatarWrapper') as HTMLDivElement;
  const avatarImg = document.getElementById('avatarImg') as HTMLImageElement;
  const avatarCaption = document.getElementById('avatarCaption') as HTMLSpanElement;

  const authForm = document.getElementById('authForm') as HTMLFormElement;
  const accountInput = document.getElementById('accountInput') as HTMLInputElement;
  const passwordInput = document.getElementById('passwordInput') as HTMLInputElement;
  const confirmPasswordInput = document.getElementById('confirmPasswordInput') as HTMLInputElement;
  const regUsernameInput = document.getElementById('regUsernameInput') as HTMLInputElement;
  const togglePasswordBtn = document.getElementById('togglePassword') as HTMLButtonElement;
  const rememberMe = document.getElementById('rememberMe') as HTMLInputElement;
  const linkForgotPassword = document.getElementById('linkForgotPassword') as HTMLAnchorElement;

  // Các phần tử cho chế độ Quên / Đặt lại mật khẩu
  const otpInput = document.getElementById('otpInput') as HTMLInputElement;
  const newPasswordInput = document.getElementById('newPasswordInput') as HTMLInputElement;
  const confirmNewPasswordInput = document.getElementById('confirmNewPasswordInput') as HTMLInputElement;
  const toggleNewPasswordBtn = document.getElementById('toggleNewPassword') as HTMLButtonElement;
  const linkBackToLogin = document.getElementById('linkBackToLogin') as HTMLAnchorElement;

  const btnAction = document.getElementById('btnAction') as HTMLButtonElement;
  const btnActionText = document.getElementById('btnActionText') as HTMLSpanElement;
  const toastNotice = document.getElementById('toastNotice') as HTMLDivElement;
  const toastMsg = document.getElementById('toastMsg') as HTMLSpanElement;

  let isRegisterMode = false;
  let isResetMode = false;
  let pendingResetEmail = '';
  let toastTimer: any = null;
  let currentAvatarIdx = 0;

  // 2. Avatar Carousel Logic (8 Avatar phong phú)
  function updateAvatarDisplay(index: number): void {
    currentAvatarIdx = (index + AVATAR_PRESETS.length) % AVATAR_PRESETS.length;
    const current = AVATAR_PRESETS[currentAvatarIdx];

    avatarImg.style.opacity = '0.4';
    avatarImg.style.transform = 'scale(0.85)';

    setTimeout(() => {
      avatarImg.src = current.url;
      avatarCaption.textContent = `${current.name} (${currentAvatarIdx + 1}/${AVATAR_PRESETS.length})`;
      avatarImg.style.opacity = '1';
      avatarImg.style.transform = 'scale(1)';
    }, 150);
  }

  btnPrevAvatar?.addEventListener('click', (e) => {
    e.stopPropagation();
    updateAvatarDisplay(currentAvatarIdx - 1);
  });

  btnNextAvatar?.addEventListener('click', (e) => {
    e.stopPropagation();
    updateAvatarDisplay(currentAvatarIdx + 1);
  });

  avatarWrapper?.addEventListener('click', () => {
    updateAvatarDisplay(currentAvatarIdx + 1);
  });

  avatarCaption?.addEventListener('click', () => {
    updateAvatarDisplay(currentAvatarIdx + 1);
  });

  // 3. Hiển thị thông báo Toast chuẩn UI/UX
  function showToast(type: 'success' | 'error' | 'info', message: string): void {
    if (toastTimer) clearTimeout(toastTimer);

    toastMsg.textContent = message;
    if (type === 'success') {
      toastNotice.style.borderLeftColor = 'var(--color-success)';
    } else if (type === 'error') {
      toastNotice.style.borderLeftColor = 'var(--color-error)';
    } else {
      toastNotice.style.borderLeftColor = 'var(--gold-primary)';
    }

    toastNotice.classList.add('show');
    toastTimer = setTimeout(() => {
      toastNotice.classList.remove('show');
    }, 3500);
  }

  // 4. Hiệu ứng Rung Lắc (Shake Animation) khi lỗi nhập liệu
  function triggerCardShake(errorMessage?: string): void {
    mainCard.classList.remove('shake');
    // Kích hoạt browser reflow để re-trigger animation
    void mainCard.offsetWidth;
    mainCard.classList.add('shake');

    if (errorMessage) {
      showToast('error', errorMessage);
    }
  }

  // 5. Chuyển đổi giữa Chế độ Đăng nhập và Đăng ký
  function setMode(registerMode: boolean): void {
    isResetMode = false;
    mainCard.classList.remove('mode-reset-password');
    isRegisterMode = registerMode;

    if (isRegisterMode) {
      tabRegister.classList.add('active');
      tabLogin.classList.remove('active');
      mainCard.classList.add('mode-register');
      btnActionText.textContent = 'ĐĂNG KÝ NGAY';
      switchAuthBtn.textContent = 'Đã có tài khoản? Đăng nhập ngay';
      if (regUsernameInput) regUsernameInput.required = true;
      if (confirmPasswordInput) confirmPasswordInput.required = true;
    } else {
      tabLogin.classList.add('active');
      tabRegister.classList.remove('active');
      mainCard.classList.remove('mode-register');
      btnActionText.textContent = 'VÀO SÒNG';
      switchAuthBtn.textContent = 'Chưa có tài khoản? Đăng ký ngay';
      if (regUsernameInput) regUsernameInput.required = false;
      if (confirmPasswordInput) confirmPasswordInput.required = false;
    }
  }

  tabLogin?.addEventListener('click', () => setMode(false));
  tabRegister?.addEventListener('click', () => setMode(true));
  switchAuthBtn?.addEventListener('click', () => setMode(!isRegisterMode));

  // 6. Ẩn / Hiện Mật khẩu (Toggle Password)
  togglePasswordBtn?.addEventListener('click', () => {
    const isPass = passwordInput.type === 'password';
    passwordInput.type = isPass ? 'text' : 'password';
    if (confirmPasswordInput) confirmPasswordInput.type = isPass ? 'text' : 'password';
    togglePasswordBtn.textContent = isPass ? 'Ẩn' : 'Hiện';
  });

  toggleNewPasswordBtn?.addEventListener('click', () => {
    const isPass = newPasswordInput.type === 'password';
    newPasswordInput.type = isPass ? 'text' : 'password';
    if (confirmNewPasswordInput) confirmNewPasswordInput.type = isPass ? 'text' : 'password';
    toggleNewPasswordBtn.textContent = isPass ? 'Ẩn' : 'Hiện';
  });

  // 7. Xử lý nút điều khiển cửa sổ Electron Frameless
  if (window.electronWindow) {
    btnMinimize?.addEventListener('click', () => window.electronWindow?.minimize());
    btnMaximize?.addEventListener('click', () => window.electronWindow?.maximize());
    btnClose?.addEventListener('click', () => window.electronWindow?.close());
  }

  // 8. Quên mật khẩu
  linkForgotPassword?.addEventListener('click', async () => {
    const email = accountInput.value.trim();
    if (!email) {
      triggerCardShake('Vui lòng nhập Email vào ô tài khoản để khôi phục.');
      accountInput.focus();
      return;
    }

    try {
      if (window.electronAuth) {
        const res = await window.electronAuth.forgotPassword({ email });
        if (res.success) {
          showToast('info', 'Đã gửi hướng dẫn khôi phục mật khẩu vào Email của bạn!');
          pendingResetEmail = email;
          isResetMode = true;
          passwordInput.required = false;
          mainCard.classList.add('mode-reset-password');
          btnActionText.textContent = 'XÁC NHẬN ĐỔI MẬT KHẨU';
        } else {
          triggerCardShake(res.error || 'Không gửi được email khôi phục.');
        }
      } else {
        showToast('info', 'Đã gửi email khôi phục mô phỏng.');
      }
    } catch (err: any) {
      triggerCardShake(err.message || 'Lỗi gửi yêu cầu khôi phục.');
    }
  });

  // Nút quay lại Đăng nhập khi đang ở chế độ Quên mật khẩu
  linkBackToLogin?.addEventListener('click', () => {
    isResetMode = false;
    passwordInput.required = true;
    mainCard.classList.remove('mode-reset-password');
    btnActionText.textContent = isRegisterMode ? 'ĐĂNG KÝ NGAY' : 'VÀO SÒNG';
  });

  // 9. Xử lý Submit Form (Đăng nhập / Đăng ký / Đặt lại mật khẩu)
  authForm?.addEventListener('submit', async (e) => {
    e.preventDefault();

    // Trường hợp 1: Đang ở chế độ Đặt lại Mật khẩu qua OTP
    if (isResetMode) {
      const email = pendingResetEmail || accountInput.value.trim();
      const otp = otpInput.value.trim();
      const newPassword = newPasswordInput.value;
      const confirmNewPassword = confirmNewPasswordInput.value;

      if (!email) {
        triggerCardShake('Vui lòng nhập Email tài khoản để khôi phục.');
        return;
      }
      if (otp.length !== 6) {
        triggerCardShake('Mã OTP phải có đúng 6 chữ số.');
        otpInput.focus();
        return;
      }
      if (newPassword.length < 6 || newPassword.length > 25) {
        triggerCardShake('Mật khẩu mới phải từ 6 đến 25 ký tự.');
        newPasswordInput.focus();
        return;
      }
      if (newPassword !== confirmNewPassword) {
        triggerCardShake('Mật khẩu xác nhận không trùng khớp.');
        confirmNewPasswordInput.focus();
        return;
      }

      btnAction.disabled = true;
      btnAction.classList.add('loading');

      try {
        if (window.electronAuth) {
          const res = await window.electronAuth.resetPassword({
            email,
            otp,
            newPassword,
            confirmNewPassword
          });

          if (res.success) {
            showToast('success', res.message || 'Đổi mật khẩu thành công! Vui lòng đăng nhập lại.');
            isResetMode = false;
            passwordInput.required = true;
            mainCard.classList.remove('mode-reset-password');
            btnActionText.textContent = 'VÀO SÒNG';
            // Dọn sạch form
            otpInput.value = '';
            newPasswordInput.value = '';
            confirmNewPasswordInput.value = '';
            passwordInput.value = '';
            accountInput.value = email;
          } else {
            triggerCardShake(res.message || 'Đổi mật khẩu không thành công.');
          }
        }
      } catch (err: any) {
        triggerCardShake(err.message || 'Lỗi hệ thống khi đổi mật khẩu.');
      } finally {
        btnAction.disabled = false;
        btnAction.classList.remove('loading');
      }
      return;
    }

    const account = accountInput.value.trim();
    const password = passwordInput.value;

    if (!account || !password) {
      triggerCardShake('Vui lòng nhập đầy đủ Tài khoản và Mật khẩu.');
      return;
    }

    // Nếu ở chế độ Đăng Ký
    if (isRegisterMode) {
      const confirmPass = confirmPasswordInput.value;
      const username = regUsernameInput.value.trim() || account.split('@')[0];

      if (password !== confirmPass) {
        triggerCardShake('Mật khẩu xác nhận không trùng khớp!');
        confirmPasswordInput.focus();
        return;
      }

      if (password.length < 6) {
        triggerCardShake('Mật khẩu phải có tối thiểu 6 ký tự.');
        passwordInput.focus();
        return;
      }

      // Bật trạng thái Loading
      btnAction.disabled = true;
      btnAction.classList.add('loading');

      try {
        if (window.electronAuth) {
          const selectedAvatar = AVATAR_PRESETS[currentAvatarIdx].url;
          const res = await window.electronAuth.register({
            email: account,
            password: password,
            username: username,
            avatar_url: selectedAvatar
          });

          if (res.success) {
            showToast('success', 'Đăng ký thành công! Hãy vào sòng ngay.');
            setMode(false);
          } else {
            triggerCardShake(res.error || 'Đăng ký không thành công.');
          }
        } else {
          showToast('success', 'Đăng ký mô phỏng thành công!');
          setMode(false);
        }
      } catch (err: any) {
        triggerCardShake(err.message || 'Lỗi kết nối khi đăng ký.');
      } finally {
        btnAction.disabled = false;
        btnAction.classList.remove('loading');
      }

      return;
    }

    // Nếu ở chế độ Đăng Nhập
    btnAction.disabled = true;
    btnAction.classList.add('loading');

    try {
      if (window.electronAuth) {
        const res = await window.electronAuth.login({
          email: account,
          password: password,
          rememberMe: rememberMe.checked
        });

        if (res.success) {
          const state = window.electronAuth.getState();
          if (state.isAuthenticated && state.profile?.id === state.user?.id) {
            window.location.replace('../lobby/lobby.html');
          } else if (!state.isLoading) {
            triggerCardShake('Tài khoản chưa có hồ sơ hợp lệ trong cơ sở dữ liệu.');
          } else {
            showToast('info', 'Đã xác thực. Đang tải hồ sơ người chơi...');
          }
        } else {
          triggerCardShake(res.error || 'Tài khoản hoặc mật khẩu không chính xác.');
        }
      } else {
        triggerCardShake('Không thể xác thực tài khoản. Vui lòng khởi động lại ứng dụng.');
      }
    } catch (err: any) {
      triggerCardShake(err.message || 'Lỗi đăng nhập vào sòng.');
    } finally {
      btnAction.disabled = false;
      btnAction.classList.remove('loading');
    }
  });

  // 10. Tự động kiểm tra trạng thái phiên cũ khi vừa mở
  if (window.electronAuth) {
    window.electronAuth.subscribe((state) => {
      if (state.isAuthenticated && state.user && state.profile?.id === state.user.id) {
        window.location.replace('../lobby/lobby.html');
      } else if (state.isAuthenticated && state.user && !state.isLoading && !state.profile) {
        showToast('error', 'Không tìm thấy hồ sơ người chơi trong cơ sở dữ liệu.');
      }
    });
  }
});

export {};
