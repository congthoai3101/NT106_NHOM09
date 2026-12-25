interface RoomPlayerView {
  id: string;
  username: string;
  avatarUrl: string | null;
  isReady: boolean;
  isHost: boolean;
  connected?: boolean;
}

interface RoomChatMessageView {
  id: string;
  senderId: string;
  username: string;
  message: string;
  sentAt: string;
}

interface RoomView {
  id: string;
  roomCode: string;
  name?: string;
  hostId: string;
  maxPlayers: number;
  status: string;
  players: RoomPlayerView[];
  chatHistory?: RoomChatMessageView[];
  chatHistoryError?: string;
}

interface PlayerRoomView {
  id: string;
  roomCode: string;
  name?: string | null;
  hostId: string;
  maxPlayers: number;
  status: string;
  playerCount: number;
  isMember: boolean;
}

interface MatchHistoryView {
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
}

type LeaderboardPeriodView = 'week' | 'month' | 'all';

interface LeaderboardEntryView {
  rank: number;
  playerId: string;
  username: string;
  avatarUrl: string | null;
  matchesPlayed: number;
  matchesWon: number;
  winRate: number;
  totalPoints: number;
}

interface GameOverStandingView {
  playerId: string;
  username?: string;
  avatarUrl?: string | null;
  placement: number;
  title?: string;
  status?: 'FINISHED' | 'FORFEIT';
  pointsEarned?: number;
  totalPoints?: number | null;
  remainingCards?: number[];
}

interface GameOverPayloadView {
  matchId?: string;
  mode?: string;
  endedAt?: string;
  persisted?: boolean;
  standings?: GameOverStandingView[];
}

const cardRanks = ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2'];
const cardSuits = ['♠', '♣', '♦', '♥'];

document.addEventListener('DOMContentLoaded', () => {
  const sidebar = document.getElementById('appSidebar') as HTMLElement;
  const friendsPanel = document.getElementById('friendsPanel') as HTMLElement;
  const sidebarToggle = document.getElementById('sidebarToggle') as HTMLButtonElement;
  const friendsPanelToggle = document.getElementById('friendsPanelToggle') as HTMLButtonElement;
  const toastContainer = document.getElementById('toastContainer') as HTMLDivElement;
  const toastTemplate = document.getElementById('toastTemplate') as HTMLTemplateElement;
  const gameCountdown = document.getElementById('gameCountdown') as HTMLDivElement;
  const gameCountdownNumber = document.getElementById('gameCountdownNumber') as HTMLElement;
  const friendSearch = document.getElementById('friendSearch') as HTMLInputElement;
  const roomGrid = document.getElementById('roomGrid')!;
  const emptyState = document.getElementById('emptyState')!;
  const emptyTitle = document.getElementById('emptyTitle')!;
  const emptyText = document.getElementById('emptyText')!;
  function setEmptyState(title: string, text = ''): void {
    emptyTitle.textContent = title;
    emptyText.textContent = text;
    emptyText.hidden = !text;
  }
  const filters = Array.from(document.querySelectorAll<HTMLButtonElement>('.filter-chip'));
  const featureStage = document.getElementById('featureStage') as HTMLDivElement;
  const mainContent = document.querySelector<HTMLElement>('.main-content')!;
  const historyList = document.getElementById('historyList') as HTMLDivElement;
  const refreshHistoryButton = document.getElementById('refreshHistoryButton') as HTMLButtonElement;
  const rankingList = document.getElementById('rankingList') as HTMLDivElement;
  const rankingMePin = document.getElementById('rankingMePin') as HTMLDivElement;
  const refreshLeaderboardButton = document.getElementById('refreshLeaderboardButton') as HTMLButtonElement;
  const periodButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.period-button[data-period]'));
  const gameOverModal = document.getElementById('gameOverModal') as HTMLDivElement;
  const gameOverSubtitle = document.getElementById('gameOverSubtitle') as HTMLElement;
  const gameOverPersistWarning = document.getElementById('gameOverPersistWarning') as HTMLDivElement;
  const gameOverStandings = document.getElementById('gameOverStandings') as HTMLTableSectionElement;
  const gameOverHistoryButton = document.getElementById('gameOverHistoryButton') as HTMLButtonElement;
  const gameOverLeaderboardButton = document.getElementById('gameOverLeaderboardButton') as HTMLButtonElement;
  const gameOverLobbyButton = document.getElementById('gameOverLobbyButton') as HTMLButtonElement;
  const roomCapacity = document.getElementById('roomCapacity') as HTMLSelectElement;
  const roomModeDescription = document.getElementById('roomModeDescription') as HTMLElement;
  const createRoomModal = document.getElementById('createRoomModal') as HTMLDivElement;
  const waitingSeats = document.querySelector<HTMLElement>('.waiting-seats');
  const featureScreens = Array.from(document.querySelectorAll<HTMLElement>('[data-screen]'));
  const roomClosedBanner = document.getElementById('roomClosedBanner') as HTMLDivElement;
  const roomClosedMessage = document.getElementById('roomClosedMessage') as HTMLSpanElement;
  let activeFilter = 'all';
  let playerRooms: PlayerRoomView[] = [];
  let currentRoom: RoomView | null = null;
  let currentUserId = '';
  let roomListLoadedFor = '';
  let historyLoadPending = false;
  let activeLeaderboardPeriod: LeaderboardPeriodView = 'all';
  let leaderboardRequestSeq = 0;
  let showingGameOver = false;
  let roomChatMessages: RoomChatMessageView[] = [];
  let chatSendPending = false;
  let myCards: number[] = [];
  let selectedCards = new Set<number>();
  let currentTurnPlayerId = '';
  let playerCardCounts: Record<string, number> = {};
  let readyReminderActive = false;
  let gameCountdownTimer: ReturnType<typeof setInterval> | undefined;

  function showGameCountdown(seconds: number): void {
    if (gameCountdownTimer) clearInterval(gameCountdownTimer);
    let remaining = seconds;
    function renderCountdownNumber(): void {
      gameCountdownNumber.textContent = String(remaining);
      gameCountdownNumber.setAttribute('aria-label', String(remaining));
      gameCountdownNumber.classList.remove('tick');
      void gameCountdownNumber.offsetWidth;
      gameCountdownNumber.classList.add('tick');
    }

    renderCountdownNumber();
    gameCountdown.style.setProperty('--countdown-duration', `${seconds}s`);
    gameCountdown.hidden = false;
    gameCountdown.classList.remove('countdown-running');
    void gameCountdown.offsetWidth;
    gameCountdown.classList.add('countdown-running');
    gameCountdownTimer = setInterval(() => {
      remaining -= 1;
      if (remaining > 0) {
        renderCountdownNumber();
        return;
      }

      if (gameCountdownTimer) clearInterval(gameCountdownTimer);
      gameCountdownTimer = undefined;
      gameCountdown.hidden = true;
    }, 1000);
  }

  function hideGameCountdown(): void {
    if (gameCountdownTimer) clearInterval(gameCountdownTimer);
    gameCountdownTimer = undefined;
    gameCountdown.classList.remove('countdown-running');
    gameCountdown.hidden = true;
  }

  function setPanelCollapsed(panel: 'sidebar' | 'friends', collapsed: boolean, persist = true): void {
    const isSidebar = panel === 'sidebar';
    const element = isSidebar ? sidebar : friendsPanel;
    const button = isSidebar ? sidebarToggle : friendsPanelToggle;
    const bodyClass = isSidebar ? 'sidebar-collapsed' : 'friends-collapsed';
    const panelName = isSidebar ? 'thanh điều hướng' : 'cột bạn bè';
    document.body.classList.toggle(bodyClass, collapsed);
    button.setAttribute('aria-expanded', String(!collapsed));
    const action = isSidebar
      ? collapsed ? 'Mở rộng' : 'Thu gọn'
      : collapsed ? 'Mở' : 'Đóng';
    button.setAttribute('aria-label', `${action} ${panelName}`);
    button.title = `${action} ${panelName}`;
    if (persist) localStorage.setItem(`lobby.${panel}Collapsed`, String(collapsed));
  }

  setPanelCollapsed('sidebar', localStorage.getItem('lobby.sidebarCollapsed') === 'true', false);
  setPanelCollapsed('friends', localStorage.getItem('lobby.friendsCollapsed') !== 'false', false);
  sidebarToggle.addEventListener('click', () => {
    setPanelCollapsed('sidebar', !document.body.classList.contains('sidebar-collapsed'));
  });
  friendsPanelToggle.addEventListener('click', () => {
    setPanelCollapsed('friends', !document.body.classList.contains('friends-collapsed'));
  });

  function redirectToLogin(): void {
    window.location.replace('../auth/auth.html');
  }

  if (!window.electronAuth) {
    redirectToLogin();
    return;
  }

  function showToast(message: string): void {
    const toast = document.importNode(toastTemplate.content, true).firstElementChild;
    if (!(toast instanceof HTMLDivElement)) throw new Error('Không thể tạo thông báo.');

    const toastMessage = toast.querySelector<HTMLParagraphElement>('.toast-message');
    const dismissButton = toast.querySelector<HTMLButtonElement>('.toast-dismiss');
    if (!toastMessage || !dismissButton) throw new Error('Mẫu thông báo không hợp lệ.');

    toastMessage.textContent = message;
    let dismissed = false;
    let toastTimer: ReturnType<typeof setTimeout>;
    const dismissToast = (): void => {
      if (dismissed) return;
      dismissed = true;
      clearTimeout(toastTimer);
      toast.classList.remove('visible');
      setTimeout(() => toast.remove(), 200);
    };

    dismissButton.addEventListener('click', dismissToast);
    toastContainer.append(toast);
    requestAnimationFrame(() => toast.classList.add('visible'));
    toastTimer = setTimeout(dismissToast, 4000);
  }

  function isRoomChatMessage(value: unknown): value is RoomChatMessageView {
    if (!value || typeof value !== 'object') return false;
    const message = value as Partial<RoomChatMessageView>;
    return typeof message.id === 'string' &&
      typeof message.senderId === 'string' &&
      typeof message.username === 'string' &&
      typeof message.message === 'string' &&
      typeof message.sentAt === 'string';
  }

  function renderChatMessages(): void {
    const container = document.getElementById('chatMessages');
    const input = document.getElementById('chatMessageInput') as HTMLInputElement | null;
    const sendButton = document.getElementById('chatSendButton') as HTMLButtonElement | null;
    if (!container || !input || !sendButton) return;

    const wasNearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 40;
    container.replaceChildren();
    if (!roomChatMessages.length) {
      const empty = document.createElement('p');
      empty.className = 'chat-empty';
      empty.textContent = currentRoom ? 'Chưa có tin nhắn. Hãy bắt đầu trò chuyện.' : 'Vào phòng để trò chuyện.';
      container.append(empty);
    } else {
      for (const chatMessage of roomChatMessages) {
        const row = document.createElement('article');
        row.className = `chat-message${chatMessage.senderId === currentUserId ? ' own-message' : ''}`;
        const meta = document.createElement('div');
        meta.className = 'chat-message-meta';
        const author = document.createElement('strong');
        author.textContent = chatMessage.username;
        const time = document.createElement('time');
        const sentAt = new Date(chatMessage.sentAt);
        time.dateTime = chatMessage.sentAt;
        time.textContent = Number.isNaN(sentAt.getTime())
          ? ''
          : sentAt.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
        const text = document.createElement('p');
        text.textContent = chatMessage.message;
        meta.append(author, time);
        row.append(meta, text);
        container.append(row);
      }
    }

    input.disabled = !currentRoom;
    sendButton.disabled = !currentRoom || chatSendPending;
    if (wasNearBottom || roomChatMessages.length <= 1) container.scrollTop = container.scrollHeight;
  }

  function setChatHistory(value: unknown): void {
    roomChatMessages = Array.isArray(value)
      ? value.filter(isRoomChatMessage).slice(-50)
      : [];
    renderChatMessages();
  }

  const REACT_EMOJIS = new Set(['😂', '😭', '😡', '❤️', '👍']);

  function appendRoomChatMessage(value: unknown): void {
    if (!currentRoom || !isRoomChatMessage(value) || roomChatMessages.some((message) => message.id === value.id)) return;
    roomChatMessages.push(value);
    if (roomChatMessages.length > 100) roomChatMessages.shift();
    renderChatMessages();

    // Khi người chơi khác gửi emoji cảm xúc -> bật bong bóng trên đúng ghế của người đó
    const trimmed = value.message.trim();
    if (REACT_EMOJIS.has(trimmed) && value.senderId !== currentUserId) {
      const senderSeat = document.querySelector<HTMLElement>(`.table-seat[data-player-id="${value.senderId}"]`);
      const seatNumber = Number(senderSeat?.dataset.roomSeat);
      if (seatNumber) {
        showPlayerReaction(seatNumber, trimmed);
      }
    }
  }

  let roomClosedTimer: ReturnType<typeof setTimeout> | undefined;
  function showRoomClosedBanner(message: string): void {
    if (!roomClosedBanner || !roomClosedMessage) return;
    roomClosedMessage.textContent = message;
    roomClosedBanner.hidden = false;
    if (roomClosedTimer) clearTimeout(roomClosedTimer);
    roomClosedTimer = setTimeout(() => { roomClosedBanner.hidden = true; }, 5000);
  }

  document.getElementById('roomClosedBannerDismiss')?.addEventListener('click', () => {
    if (roomClosedBanner) roomClosedBanner.hidden = true;
    if (roomClosedTimer) { clearTimeout(roomClosedTimer); roomClosedTimer = undefined; }
  });

  function showScreen(screenName?: string): void {
    if (!screenName) {
      featureStage.hidden = true;
      mainContent.hidden = false;
      if (currentUserId) void refreshMyRooms();
      return;
    }

    mainContent.hidden = true;
    featureStage.hidden = false;
    featureScreens.forEach((screen) => {
      screen.hidden = screen.dataset.screen !== screenName;
    });

    const activeNav = screenName === 'leaderboard'
      ? 'Bảng xếp hạng'
      : screenName === 'history'
        ? 'Lịch sử'
        : 'Sảnh chơi';
    document.querySelectorAll<HTMLButtonElement>('.nav-item').forEach((item) => {
      item.classList.toggle('active', item.dataset.nav === activeNav);
    });
    if (screenName === 'history') void refreshMatchHistory();
    if (screenName === 'leaderboard') void refreshLeaderboard(activeLeaderboardPeriod);
  }

  /**
   * Tạo huy hiệu số hạng (Vàng/Bạc/Đồng cho Top 1-2-3, số thường cho hạng sau).
   */
  function createRankBadge(rank: number): HTMLSpanElement {
    const badge = document.createElement('span');
    const tier = rank === 1 ? '1' : rank === 2 ? '2' : rank === 3 ? '3' : 'n';
    badge.className = `rank-badge rank-badge-${tier}`;
    badge.textContent = String(rank);
    return badge;
  }

  /**
   * Tạo nhãn "Bạn" để đánh dấu dòng của người chơi hiện tại.
   */
  function createMeTag(): HTMLSpanElement {
    const tag = document.createElement('span');
    tag.className = 'me-tag';
    tag.textContent = 'Bạn';
    return tag;
  }

  /**
   * Hiển thị trạng thái loading, rỗng hoặc lỗi (kèm nút thử lại) trên Bảng xếp hạng.
   */
  function renderLeaderboardState(title: string, message = '', showRetry = false): void {
    const state = document.createElement('div');
    state.className = 'ranking-state';
    const heading = document.createElement('strong');
    heading.textContent = title;
    state.append(heading);
    if (message) {
      const description = document.createElement('p');
      description.textContent = message;
      state.append(description);
    }
    if (showRetry) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'secondary-button';
      retry.textContent = 'Tải lại';
      retry.addEventListener('click', () => void refreshLeaderboard(activeLeaderboardPeriod));
      state.append(retry);
    }
    rankingList.replaceChildren(state);
    rankingMePin.hidden = true;
    rankingMePin.replaceChildren();
  }

  /**
   * Tạo 1 dòng người chơi trên Bảng xếp hạng.
   */
  function createLeaderboardRow(entry: LeaderboardEntryView): HTMLDivElement {
    const row = document.createElement('div');
    const isMe = entry.playerId === currentUserId;
    row.className = `ranking-row${isMe ? ' is-me' : ''}`;

    const rankCell = document.createElement('div');
    rankCell.append(createRankBadge(entry.rank));

    const playerCell = document.createElement('div');
    playerCell.className = 'ranking-player';
    const avatar = document.createElement('span');
    avatar.className = 'ranking-avatar';
    if (entry.avatarUrl && /^https?:\/\//i.test(entry.avatarUrl)) {
      const img = document.createElement('img');
      img.src = entry.avatarUrl;
      img.alt = '';
      avatar.append(img);
    } else {
      avatar.textContent = (entry.username || '?').trim().charAt(0).toUpperCase();
    }
    const name = document.createElement('span');
    name.className = 'ranking-name';
    name.textContent = entry.username;
    playerCell.append(avatar, name);
    if (isMe) playerCell.append(createMeTag());

    const played = document.createElement('span');
    played.className = 'ranking-num';
    played.textContent = String(entry.matchesPlayed);

    const winRate = document.createElement('span');
    winRate.className = 'ranking-num';
    winRate.textContent = `${Number(entry.winRate).toFixed(1)}%`;

    const points = document.createElement('span');
    points.className = 'ranking-points';
    points.textContent = String(entry.totalPoints);

    row.append(rankCell, playerCell, played, winRate, points);
    return row;
  }

  /**
   * Render danh sách Bảng xếp hạng và ghim dòng bản thân ở đáy nếu nằm ngoài trang hiện tại.
   */
  function renderLeaderboard(entries: LeaderboardEntryView[], me: LeaderboardEntryView | null): void {
    if (!entries.length) {
      renderLeaderboardState(
        'Chưa có bảng xếp hạng',
        'Chưa có ván PvP hoàn thành nào trong kỳ lọc này.'
      );
      return;
    }

    rankingList.replaceChildren(...entries.map(createLeaderboardRow));
    const meVisibleInList = me ? entries.some((entry) => entry.playerId === me.playerId) : true;
    if (me && !meVisibleInList) {
      rankingMePin.replaceChildren(createLeaderboardRow(me));
      rankingMePin.hidden = false;
    } else {
      rankingMePin.hidden = true;
      rankingMePin.replaceChildren();
    }
  }

  /**
   * Tải Bảng xếp hạng theo kỳ lọc, bỏ qua kết quả cũ nếu người chơi đã bấm đổi kỳ nhanh hơn.
   */
  async function refreshLeaderboard(period: LeaderboardPeriodView): Promise<void> {
    const requestId = ++leaderboardRequestSeq;
    activeLeaderboardPeriod = period;
    periodButtons.forEach((button) => {
      button.classList.toggle('selected', button.dataset.period === period);
    });
    refreshLeaderboardButton.disabled = true;
    renderLeaderboardState('Đang tải bảng xếp hạng...');

    try {
      if (!window.electronAuth) throw new Error('Không thể kết nối dịch vụ bảng xếp hạng.');
      const data = await window.electronAuth.getLeaderboard(period, 50, 0);
      if (requestId !== leaderboardRequestSeq) return;
      renderLeaderboard(data.entries, data.me);
    } catch (error) {
      if (requestId !== leaderboardRequestSeq) return;
      renderLeaderboardState(
        'Không thể tải bảng xếp hạng',
        error instanceof Error ? error.message : 'Vui lòng thử lại sau.',
        true
      );
    } finally {
      if (requestId === leaderboardRequestSeq) {
        refreshLeaderboardButton.disabled = false;
      }
    }
  }

  /**
   * Định dạng nhãn thứ hạng trên UI (2p dùng Thắng/Thua, 4p dùng Nhất/Nhì/Ba/Bét).
   */
  function getPlacementTitle(placement: number, isDuel: boolean, forHistory = false): string {
    if (isDuel) return placement === 1 ? 'Thắng' : 'Thua';
    const labels = forHistory
      ? ['Về nhất', 'Về nhì', 'Về ba', 'Về tư']
      : ['Nhất', 'Nhì', 'Ba', 'Bét'];
    return labels[placement - 1] ?? (forHistory ? 'Về tư' : 'Bét');
  }

  /**
   * Đóng modal Tổng kết cuối ván và gỡ cờ showingGameOver.
   */
  function closeGameOverModal(): void {
    showingGameOver = false;
    gameOverModal.hidden = true;
  }

  /**
   * Render thẻ mini-card cho các lá bài còn lại trên tay ở cuối ván.
   */
  function createRemainingCardsCell(cards: number[]): HTMLElement {
    const wrapper = document.createElement('div');
    if (!cards.length) {
      const empty = document.createElement('span');
      empty.className = 'game-over-empty-hand';
      empty.textContent = 'Hết bài';
      wrapper.append(empty);
      return wrapper;
    }

    wrapper.className = 'game-over-cards';
    for (const card of cards) {
      if (!Number.isInteger(card) || card < 0 || card > 51) continue;
      const chip = document.createElement('span');
      const isRed = card % 4 >= 2;
      chip.className = `mini-card${isRed ? ' red-card' : ''}`;
      chip.textContent = `${cardRanks[Math.floor(card / 4)]}${cardSuits[card % 4]}`;
      wrapper.append(chip);
    }
    return wrapper;
  }

  /**
   * Mở modal Tổng kết cuối ván với bảng 6 cột từ dữ liệu GAME_OVER_BC (3017).
   */
  function openGameOverModal(payload: GameOverPayloadView): void {
    const standings = Array.isArray(payload.standings)
      ? [...payload.standings].sort((a, b) => a.placement - b.placement)
      : [];
    const isDuel = payload.mode === '2p' || standings.length === 2;
    const matchTag = typeof payload.matchId === 'string' ? payload.matchId.slice(0, 6) : '';
    gameOverSubtitle.textContent = matchTag
      ? `Chế độ ${isDuel ? '2' : '4'} người · Mã ván #${matchTag}`
      : `Chế độ ${isDuel ? '2' : '4'} người`;
    gameOverPersistWarning.hidden = payload.persisted !== false;

    const rows = standings.map((entry) => {
      const tr = document.createElement('tr');
      const isMe = entry.playerId === currentUserId;
      if (isMe) tr.className = 'is-me';

      const rankTd = document.createElement('td');
      const rankWrap = document.createElement('span');
      rankWrap.className = 'game-over-rank-cell';
      const rankTitle = document.createElement('span');
      rankTitle.textContent = getPlacementTitle(entry.placement, isDuel, false);
      rankWrap.append(createRankBadge(entry.placement), rankTitle);
      rankTd.append(rankWrap);

      const playerTd = document.createElement('td');
      const playerWrap = document.createElement('span');
      playerWrap.className = 'game-over-player-cell';
      const playerName = document.createElement('span');
      playerName.textContent = entry.username ||
        currentRoom?.players.find((player) => player.id === entry.playerId)?.username ||
        entry.playerId;
      playerWrap.append(playerName);
      if (isMe) playerWrap.append(createMeTag());
      playerTd.append(playerWrap);

      const statusTd = document.createElement('td');
      const statusBadge = document.createElement('span');
      const isForfeit = entry.status === 'FORFEIT';
      statusBadge.className = `game-over-status ${isForfeit ? 'is-forfeit' : 'is-finished'}`;
      statusBadge.textContent = isForfeit ? 'Bỏ cuộc' : 'Hoàn thành';
      statusTd.append(statusBadge);

      const cardsTd = document.createElement('td');
      const remaining = Array.isArray(entry.remainingCards) ? entry.remainingCards : [];
      cardsTd.append(createRemainingCardsCell(remaining));

      const earnedTd = document.createElement('td');
      const earned = typeof entry.pointsEarned === 'number' ? entry.pointsEarned : 0;
      earnedTd.className = `col-num game-over-points${earned > 0 ? ' positive' : ''}`;
      earnedTd.textContent = earned > 0 ? `+${earned}` : '0';

      const totalTd = document.createElement('td');
      const hasTotal = payload.persisted !== false && typeof entry.totalPoints === 'number';
      totalTd.className = `col-num game-over-total${hasTotal ? '' : ' is-empty'}`;
      totalTd.textContent = hasTotal ? String(entry.totalPoints) : '—';

      tr.append(rankTd, playerTd, statusTd, cardsTd, earnedTd, totalTd);
      return tr;
    });

    gameOverStandings.replaceChildren(...rows);
    gameOverModal.hidden = false;
    gameOverLobbyButton.focus();
  }

  function renderHistoryState(title: string, message = ''): void {
    const state = document.createElement('div');
    state.className = 'history-state';
    const heading = document.createElement('strong');
    heading.textContent = title;
    state.append(heading);
    if (message) {
      const description = document.createElement('p');
      description.textContent = message;
      state.append(description);
    }
    historyList.replaceChildren(state);
  }

  /**
   * Chuẩn hóa nhãn kết quả & thứ hạng cho từng dòng lịch sử (2p dùng Thắng/Thua).
   */
  function formatHistoryStatus(entry: MatchHistoryView): { label: string; key: string; rank: string } {
    const isDuel = entry.mode === '2p' || entry.maxPlayers === 2;
    const placementLabel = Number.isInteger(entry.placement) &&
      entry.placement !== null &&
      entry.placement >= 1 &&
      entry.placement <= entry.maxPlayers
      ? getPlacementTitle(entry.placement, isDuel, true)
      : '';

    if (entry.resultStatus === 'LEFT') {
      return { label: 'Đã rời phòng', key: 'LEFT', rank: '—' };
    }
    if (entry.resultStatus === 'CANCELLED' || entry.status === 'CANCELLED') {
      return { label: 'Phòng bị hủy', key: 'CANCELLED', rank: '—' };
    }
    if (entry.resultStatus === 'FORFEIT') {
      return { label: 'Thua · Bỏ cuộc', key: 'FORFEIT', rank: placementLabel || '—' };
    }
    if (entry.resultStatus === 'FINISHED' || entry.status === 'COMPLETED') {
      if (entry.placement === 1) {
        return { label: 'Thắng', key: 'WIN', rank: placementLabel || 'Về nhất' };
      }
      if (placementLabel) {
        return { label: 'Thua', key: 'LOSS', rank: placementLabel };
      }
      return { label: 'Đã kết thúc', key: 'FINISHED', rank: '—' };
    }
    if (entry.status === 'PLAYING') {
      return { label: 'Đang diễn ra', key: 'PLAYING', rank: '—' };
    }
    return { label: 'Đang chờ', key: 'WAITING', rank: '—' };
  }

  function renderMatchHistory(entries: MatchHistoryView[]): void {
    if (entries.length === 0) {
      renderHistoryState('Chưa có lịch sử trận đấu', 'Kết quả và các lần rời phòng sẽ được lưu tại đây.');
      return;
    }

    const cards = entries.map((entry) => {
      const card = document.createElement('article');
      card.className = 'history-card';
      const details = document.createElement('div');
      const title = document.createElement('h2');
      const roomName = typeof entry.roomName === 'string' ? entry.roomName.trim() : '';
      title.textContent = roomName || `Phòng ${entry.roomCode}`;
      const playerCount = document.createElement('p');
      playerCount.className = 'history-player-count';
      playerCount.textContent = `${entry.maxPlayers} người chơi`;
      details.append(title, playerCount);

      const roomCode = document.createElement('p');
      roomCode.className = 'history-room-code';
      roomCode.textContent = entry.roomCode;
      const result = document.createElement('div');
      result.className = 'history-card-result';
      const formattedStatus = formatHistoryStatus(entry);
      card.dataset.status = formattedStatus.key;
      result.dataset.status = formattedStatus.key;
      const resultLabel = document.createElement('strong');
      resultLabel.className = 'history-status';
      resultLabel.dataset.status = formattedStatus.key;
      resultLabel.textContent = formattedStatus.label;
      result.append(resultLabel);

      const rank = document.createElement('p');
      rank.className = 'history-rank';
      rank.textContent = formattedStatus.rank;

      const points = document.createElement('p');
      const showPoints = entry.resultStatus === 'FINISHED' || entry.resultStatus === 'FORFEIT';
      const earned = typeof entry.pointsEarned === 'number' ? entry.pointsEarned : 0;
      points.className = `history-points${showPoints && earned > 0 ? ' positive' : ''}`;
      points.textContent = showPoints ? (earned > 0 ? `+${earned}` : '0') : '—';

      const playedAt = document.createElement('time');
      playedAt.className = 'history-played-at';
      playedAt.dateTime = entry.endedAt || entry.startedAt || entry.createdAt;
      const timestamp = new Date(playedAt.dateTime);
      playedAt.textContent = Number.isNaN(timestamp.getTime())
        ? 'Không rõ'
        : timestamp.toLocaleString('vi-VN', { dateStyle: 'medium', timeStyle: 'short' });
      card.append(details, roomCode, result, rank, points, playedAt);
      return card;
    });
    historyList.replaceChildren(...cards);
  }

  async function refreshMatchHistory(): Promise<void> {
    if (historyLoadPending) return;
    historyLoadPending = true;
    refreshHistoryButton.disabled = true;
    renderHistoryState('Đang tải lịch sử...');
    try {
      if (!window.electronAuth) throw new Error('Không thể kết nối dịch vụ lịch sử.');
      const history = await window.electronAuth.listMyHistory();
      renderMatchHistory(history);
    } catch (error) {
      renderHistoryState(
        'Không thể tải lịch sử',
        error instanceof Error ? error.message : 'Vui lòng thử lại sau.'
      );
    } finally {
      historyLoadPending = false;
      refreshHistoryButton.disabled = false;
    }
  }

  function updateRoomModePreview(): void {
    const capacity = Number(roomCapacity.value);
    roomModeDescription.textContent = `Đấu ${capacity} người · 13 lá mỗi người · Chặt heo theo luật chuẩn`;
    document.querySelectorAll<HTMLElement>('[data-room-seat]').forEach((seat) => {
      seat.hidden = Number(seat.dataset.roomSeat) > capacity;
    });
    waitingSeats?.classList.toggle('duel-mode', capacity === 2);
  }

  roomCapacity.addEventListener('change', updateRoomModePreview);
  updateRoomModePreview();

  function setPlayerName(name: string, avatarUrl: string | null): void {
    const firstName = name.trim().split(/\s+/).pop() || name;
    document.getElementById('welcomeName')!.textContent = firstName;
    document.getElementById('headerName')!.textContent = name;
    const avatar = document.getElementById('headerAvatar') as HTMLImageElement;
    const localAvatars: Record<string, string> = {
      avatar_chibi_boy: '../../assets/avatars/avatar_chibi_boy.jpg',
      avatar_chibi_girl: '../../assets/avatars/avatar_chibi_girl.jpg',
      avatar_chibi_ace: '../../assets/avatars/avatar_chibi_ace.jpg',
      avatar_lucky_cat: '../../assets/avatars/avatar_lucky_cat.jpg'
    };
    const resolvedAvatar = avatarUrl && (avatarUrl.includes('/') || avatarUrl.startsWith('data:'))
      ? avatarUrl
      : avatarUrl ? localAvatars[avatarUrl] : undefined;
    if (resolvedAvatar) {
      avatar.src = resolvedAvatar;
      avatar.hidden = false;
    } else {
      avatar.hidden = true;
    }
    const headerInitial = document.getElementById('headerInitial');
    if (headerInitial) {
      headerInitial.textContent = firstName.slice(0, 1).toLocaleUpperCase('vi');
      headerInitial.hidden = Boolean(resolvedAvatar);
    }

    document.getElementById('tableSelfName')!.textContent = name;
    for (const id of ['tableSelfAvatar']) {
      const avatarSlot = document.getElementById(id)!;
      avatarSlot.replaceChildren();
      if (resolvedAvatar) {
        const image = document.createElement('img');
        image.src = resolvedAvatar;
        image.alt = '';
        avatarSlot.append(image);
      } else {
        avatarSlot.textContent = firstName.slice(0, 1).toLocaleUpperCase('vi');
      }
    }
  }

  function renderRoomSeats(): void {
    if (!currentRoom) return;
    const waitingSeatsElement = document.getElementById('waitingSeats')!;
    waitingSeatsElement.replaceChildren();
    waitingSeatsElement.classList.toggle('duel-mode', currentRoom.maxPlayers === 2);

    for (let index = 0; index < currentRoom.maxPlayers; index++) {
      const player = currentRoom.players[index];
      const seat = document.createElement('div');
      seat.className = `waiting-seat${player ? ' occupied-seat' : ''}${player?.id === currentRoom.hostId ? ' host-seat' : ''}`;
      if (player && player.connected === false) seat.classList.add('disconnected-seat');
      else if (player) seat.classList.add(player.isReady ? 'ready-seat' : 'not-ready-seat');
      const avatar = document.createElement('div');
      avatar.className = 'waiting-avatar';
      if (player?.avatarUrl) {
        const image = document.createElement('img');
        image.src = player.avatarUrl;
        image.alt = '';
        avatar.append(image);
      } else {
        avatar.textContent = player ? player.username.slice(0, 1).toLocaleUpperCase('vi') : '+';
      }
      const name = document.createElement('strong');
      name.textContent = player?.username || 'Chỗ trống';
      seat.append(avatar, name);
      if (player) {
        const detail = document.createElement('small');
        detail.textContent = player.connected === false
          ? 'Mất kết nối'
          : player.isReady ? 'Sẵn sàng' : 'Chưa sẵn sàng';
        seat.append(detail);
      }
      if (player?.id === currentRoom.hostId) {
        const badge = document.createElement('span');
        badge.className = 'seat-host-badge';
        badge.textContent = 'CHỦ';
        badge.setAttribute('aria-label', 'Chủ phòng');
        seat.append(badge);
      } else if (player && currentRoom.hostId === currentUserId && currentRoom.status === 'WAITING') {
        const kickButton = document.createElement('button');
        kickButton.type = 'button';
        kickButton.className = 'seat-kick';
        kickButton.textContent = 'Mời ra';
        kickButton.setAttribute('aria-label', `Mời ${player.username} ra khỏi phòng`);
        kickButton.addEventListener('click', () => {
          if (!window.confirm(`Mời ${player.username} ra khỏi phòng?`)) return;
          kickButton.disabled = true;
          void window.electronAuth!.kickGamePlayer(player.id)
            .then((result) => {
              if (result.success !== true) showToast(String(result.message || 'Không thể mời người chơi ra.'));
            })
            .catch((error) => showToast(error instanceof Error ? error.message : 'Không thể mời người chơi ra.'))
            .finally(() => { kickButton.disabled = false; });
        });
        seat.append(kickButton);
      }
      waitingSeatsElement.append(seat);
    }

    document.getElementById('waitingRoomName')!.textContent = currentRoom.name || `Phòng ${currentRoom.roomCode}`;
    document.getElementById('roomCodeText')!.textContent = currentRoom.roomCode;
    document.getElementById('roomStatusText')!.textContent = currentRoom.status === 'PLAYING'
      ? 'Đang chơi'
      : currentRoom.status === 'FINISHED' ? 'Đã kết thúc' : 'Đang chờ';
    const roundNumber = document.getElementById('gameRoundNumber')!;
    const roundStatus = document.getElementById('gameRoundStatus')!;
    const allPlayersReady = currentRoom.players.length === currentRoom.maxPlayers &&
      currentRoom.players.every((player) => player.isReady && player.connected !== false);
    roundNumber.textContent = currentRoom.status === 'WAITING' ? '—' : '1';
    roundStatus.textContent = currentRoom.status === 'PLAYING'
      ? 'Đang chơi'
      : currentRoom.status === 'FINISHED'
        ? 'Đã kết thúc'
        : allPlayersReady ? 'Sẵn sàng bắt đầu' : 'Chờ người chơi';
    const emptySeats = currentRoom.maxPlayers - currentRoom.players.length;
    document.getElementById('roomWaitingHint')!.textContent = emptySeats > 0
      ? `${currentRoom.players.length}/${currentRoom.maxPlayers} · Còn ${emptySeats} chỗ`
      : allPlayersReady ? 'Đã sẵn sàng' : 'Chờ sẵn sàng';
    const readyButton = document.getElementById('readyButton') as HTMLButtonElement;
    const myPlayer = currentRoom.players.find((player) => player.id === currentUserId);
    readyButton.hidden = currentRoom.status !== 'WAITING' || !myPlayer;
    readyButton.textContent = myPlayer?.isReady ? 'Bỏ sẵn sàng' : 'Sẵn sàng';
    readyButton.classList.toggle('ready-attention', readyReminderActive && !myPlayer?.isReady);
    readyButton.classList.toggle('primary-button', currentRoom.hostId !== currentUserId);
    readyButton.classList.toggle('secondary-button', currentRoom.hostId === currentUserId);
    const startButton = document.getElementById('startGameButton') as HTMLButtonElement;
    startButton.hidden = currentRoom.status !== 'WAITING' || currentRoom.hostId !== currentUserId;
    startButton.disabled = currentRoom.players.length !== currentRoom.maxPlayers ||
      currentRoom.players.some((player) => player.connected === false);

    renderTableSeats();
  }

  function renderTableSeats(): void {
    const room = currentRoom;
    if (!room) return;
    const felt = document.querySelector<HTMLElement>('.table-felt');
    if (!felt) return;
    felt.querySelectorAll<HTMLElement>('.table-seat:not(.table-seat-bottom)').forEach((seat) => seat.remove());

    // Đảm bảo ghế của mình (vị trí 1) có playerId để nhận diện
    const selfSeat = felt.querySelector<HTMLElement>('.table-seat-bottom');
    if (selfSeat) {
      selfSeat.dataset.playerId = currentUserId;
      selfSeat.dataset.roomSeat = '1';
    }

    const opponents = room.players.filter((player) => player.id !== currentUserId);
    const positions = ['table-seat-top', 'table-seat-left', 'table-seat-right'];
    const seatNumbers = [2, 3, 4];

    opponents.forEach((player, index) => {
      const seatNumber = seatNumbers[index];
      const seat = document.createElement('div');
      seat.className = `table-seat ${positions[index]}`;
      seat.dataset.roomSeat = String(seatNumber);
      seat.dataset.playerId = player.id;

      const avatarWrap = document.createElement('div');
      avatarWrap.className = 'seat-avatar-wrap';

      const avatar = document.createElement('span');
      avatar.className = 'table-avatar';
      avatar.textContent = player.username.slice(0, 1).toLocaleUpperCase('vi');

      const reactBubble = document.createElement('span');
      reactBubble.className = 'react-bubble';
      reactBubble.dataset.reactSeat = String(seatNumber);
      reactBubble.hidden = true;

      avatarWrap.append(avatar, reactBubble);

      const name = document.createElement('strong');
      name.textContent = player.username;
      const detail = document.createElement('small');
      detail.textContent = `${room.status === 'PLAYING' ? `Còn ${playerCardCounts[player.id] ?? 13} lá · ` : ''}${player.id === currentTurnPlayerId ? 'Đến lượt' : 'Đối thủ'}`;

      seat.append(avatarWrap, name, detail);
      felt.append(seat);
    });
  }

  function applyRoom(value: unknown, targetScreen: 'waiting-room' | 'table' = 'waiting-room'): void {
    if (!value || typeof value !== 'object') return;
    const payload = value as Record<string, unknown>;
    const roomData = (payload.room && typeof payload.room === 'object' ? payload.room : payload) as Partial<RoomView>;
    if (typeof roomData.roomCode !== 'string' || typeof roomData.hostId !== 'string') return;
    currentRoom = {
      id: typeof roomData.id === 'string' ? roomData.id : '',
      roomCode: roomData.roomCode,
      hostId: roomData.hostId,
      maxPlayers: roomData.maxPlayers === 2 ? 2 : 4,
      status: typeof roomData.status === 'string' ? roomData.status : 'WAITING',
      name: typeof roomData.name === 'string' ? roomData.name : undefined,
      players: Array.isArray(roomData.players) ? roomData.players as RoomPlayerView[] : []
    };
    readyReminderActive = false;
    setChatHistory(roomData.chatHistory);
    if (typeof roomData.chatHistoryError === 'string') showToast(roomData.chatHistoryError);
    localStorage.setItem('currentRoomCode', currentRoom.roomCode);
    renderRooms();
    renderRoomSeats();
    showScreen(targetScreen);
  }

  function updateGameControls(): void {
    const isMyTurn = Boolean(currentUserId && currentTurnPlayerId === currentUserId);
    const playButton = document.getElementById('playCardsButton') as HTMLButtonElement;
    const passButton = document.getElementById('passTurnButton') as HTMLButtonElement;
    playButton.disabled = !isMyTurn || selectedCards.size === 0;
    passButton.disabled = !isMyTurn;
    document.getElementById('handStatus')!.textContent = isMyTurn ? 'Lượt của bạn' : 'Đang chờ lượt';
    document.getElementById('gameStatusText')!.textContent = isMyTurn ? 'Lượt của bạn' : 'Đang đấu';
    renderTableSeats();
  }

  function renderHand(): void {
    const handContainer = document.getElementById('handCards')!;
    handContainer.replaceChildren();
    handContainer.hidden = false;
    document.getElementById('handPlaceholder')!.hidden = true;
    for (const card of myCards) {
      const cardButton = document.createElement('button');
      const suit = cardSuits[card % 4];
      cardButton.type = 'button';
      cardButton.className = `playing-card${card % 4 >= 2 ? ' red-card' : ''}${selectedCards.has(card) ? ' selected' : ''}`;
      cardButton.textContent = `${cardRanks[Math.floor(card / 4)]}${suit}`;
      cardButton.setAttribute('aria-pressed', String(selectedCards.has(card)));
      cardButton.addEventListener('click', () => {
        if (selectedCards.has(card)) selectedCards.delete(card);
        else selectedCards.add(card);
        renderHand();
        updateGameControls();
      });
      handContainer.append(cardButton);
    }
    updateGameControls();
  }

  function handleGameEvent(event: { opcode: number; payload: Record<string, unknown> }): void {
    const { opcode, payload } = event;
    if (opcode === 2005 && currentRoom && payload.player && typeof payload.player === 'object') {
      const player = payload.player as RoomPlayerView;
      const existingIndex = currentRoom.players.findIndex((entry) => entry.id === player.id);
      if (existingIndex < 0) currentRoom.players.push(player);
      else currentRoom.players[existingIndex] = { ...currentRoom.players[existingIndex], ...player, connected: true };
      renderRoomSeats();
    } else if (opcode === 2009 && currentRoom && typeof payload.playerId === 'string') {
      if (payload.disconnected === true) {
        currentRoom.players = currentRoom.players.map((player) =>
          player.id === payload.playerId ? { ...player, connected: false } : player
        );
      } else {
        currentRoom.players = currentRoom.players.filter((player) => player.id !== payload.playerId);
      }
      renderRoomSeats();
    } else if (opcode === 2012 && currentRoom && typeof payload.playerId === 'string') {
      currentRoom.players = currentRoom.players.map((player) => player.id === payload.playerId
        ? { ...player, isReady: payload.isReady === true }
        : player);
      if (payload.playerId === currentUserId && payload.isReady === true) readyReminderActive = false;
      renderRoomSeats();
    } else if (opcode === 2018 && currentRoom && Array.isArray(payload.playerIds) &&
      payload.playerIds.includes(currentUserId) &&
      !currentRoom.players.find((player) => player.id === currentUserId)?.isReady) {
      readyReminderActive = true;
      renderRoomSeats();
      showToast('Chủ phòng muốn bắt đầu. Hãy ấn “Sẵn sàng”.');
    } else if (opcode === 2019 && currentRoom && Number.isInteger(payload.seconds) &&
      Number(payload.seconds) > 0 && Number(payload.seconds) <= 10) {
      showGameCountdown(Number(payload.seconds));
    } else if (opcode === 2017) {
      currentRoom = null;
      readyReminderActive = false;
      hideGameCountdown();
      setChatHistory([]);
      myCards = [];
      selectedCards.clear();
      playerCardCounts = {};
      currentTurnPlayerId = '';
      localStorage.removeItem('currentRoomCode');
      showScreen();
      void refreshMyRooms();
      showToast(typeof payload.message === 'string' ? payload.message : 'Bạn đã được mời ra khỏi phòng.');
    } else if (opcode === 4002) {
      appendRoomChatMessage(payload);
    } else if (opcode === 3001 && Array.isArray(payload.myCards)) {
      hideGameCountdown();
      myCards = payload.myCards.filter((card): card is number => Number.isInteger(card));
      playerCardCounts = payload.playerCardCounts && typeof payload.playerCardCounts === 'object'
        ? payload.playerCardCounts as Record<string, number>
        : {};
      selectedCards.clear();
      currentTurnPlayerId = String(payload.firstTurnPlayerId || '');
      if (currentRoom) currentRoom.status = 'PLAYING';
      renderRoomSeats();
      showScreen('table');
      renderHand();
    } else if (opcode === 3003 && typeof payload.playerId === 'string') {
      currentTurnPlayerId = payload.playerId;
      updateGameControls();
    } else if (opcode === 3007 && Array.isArray(payload.cards)) {
      if (payload.playerId === currentUserId) {
        const played = payload.cards as number[];
        myCards = myCards.filter((card) => !played.includes(card));
        selectedCards.clear();
        renderHand();
      }
      if (payload.playerCardCounts && typeof payload.playerCardCounts === 'object') {
        playerCardCounts = payload.playerCardCounts as Record<string, number>;
      }
      document.getElementById('gameTableCards')!.textContent = `${String(payload.combination || 'Bài')} · ${Array.from(payload.cards as number[], (card) => `${cardRanks[Math.floor(card / 4)]}${cardSuits[card % 4]}`).join(' ')}`;
      if (typeof payload.nextTurnPlayerId === 'string') currentTurnPlayerId = payload.nextTurnPlayerId;
      updateGameControls();
    } else if (opcode === 3011 && typeof payload.playerId === 'string') {
      const actorName = currentRoom?.players.find((player) => player.id === payload.playerId)?.username || 'Người chơi';
      document.getElementById('gameTableCards')!.textContent = payload.automatic === true
        ? `${actorName} hết giờ — tự động bỏ lượt`
        : `${actorName} đã bỏ lượt`;
      if (typeof payload.nextTurnPlayerId === 'string') currentTurnPlayerId = payload.nextTurnPlayerId;
      updateGameControls();
    } else if (opcode === 3013 && typeof payload.leaderPlayerId === 'string') {
      currentTurnPlayerId = payload.leaderPlayerId;
      document.getElementById('gameTableCards')!.textContent = 'Vòng mới — bài giữa bàn đã được bỏ';
      updateGameControls();
    } else if (opcode === 3017) {
      showingGameOver = true;
      localStorage.removeItem('currentRoomCode');
      if (currentRoom) {
        currentRoom.status = 'FINISHED';
        renderRoomSeats();
      }
      currentTurnPlayerId = '';
      updateGameControls();
      document.getElementById('gameStatusText')!.textContent = 'Ván đấu kết thúc';
      document.getElementById('handStatus')!.textContent = 'Ván đấu đã kết thúc';
      openGameOverModal(payload as unknown as GameOverPayloadView);
    } else if (opcode === 1006 && payload.success === true) {
      const hasCards = Array.isArray(payload.myCards);
      applyRoom(payload.room, hasCards ? 'table' : 'waiting-room');
      if (Array.isArray(payload.myCards)) {
        myCards = payload.myCards.filter((card): card is number => Number.isInteger(card));
        currentTurnPlayerId = String(payload.currentTurnPlayerId || '');
        playerCardCounts = payload.playerCardCounts && typeof payload.playerCardCounts === 'object'
          ? payload.playerCardCounts as Record<string, number>
          : {};
        const tableCards = Array.isArray(payload.tableCards)
          ? payload.tableCards.filter((card): card is number => Number.isInteger(card) && card >= 0 && card <= 51)
          : [];
        document.getElementById('gameTableCards')!.textContent = tableCards.length
          ? `${String(payload.lastCombination || 'Bài')} · ${tableCards.map((card) => `${cardRanks[Math.floor(card / 4)]}${cardSuits[card % 4]}`).join(' ')}`
          : 'Chưa có bài trên bàn';
        showScreen('table');
        void refreshMyRooms();
        renderHand();
      }
    } else if (opcode === 3006 || opcode === 3010 || opcode === 2014) {
      if (payload.success === false) showToast(String(payload.message || 'Thao tác không thành công.'));
    } else if (opcode === 2010) {
      // ROOM_CLOSED_BC: luôn dọn state phòng ngầm, chỉ đá về sảnh nếu không đang hiện Tổng kết
      const closedReason = typeof payload.reason === 'string' ? payload.reason : 'Phòng đã bị đóng bởi chủ phòng.';
      const matchEnded = payload.matchEnded === true;
      currentRoom = null;
      setChatHistory([]);
      myCards = [];
      selectedCards.clear();
      playerCardCounts = {};
      currentTurnPlayerId = '';
      localStorage.removeItem('currentRoomCode');
      void refreshMyRooms();
      if (showingGameOver || matchEnded) return;
      showScreen();
      showRoomClosedBanner(closedReason);
    } else if (opcode === 4999 || (payload.type && typeof payload.message === 'string')) {
      showToast(String(payload.message));
    }
  }

  window.electronAuth.subscribe((state) => {
    if (state.isLoading) return;
    if (!state.isAuthenticated || !state.user || !state.profile || state.profile.id !== state.user.id) {
      redirectToLogin();
      return;
    }

    currentUserId = state.user.id;
    if (state.session?.access_token) void window.electronAuth!.updateGameToken(state.session.access_token);
    if (roomListLoadedFor !== currentUserId) {
      roomListLoadedFor = currentUserId;
      void refreshMyRooms();
    }
    setPlayerName(state.profile.username, state.profile.avatarUrl);
    document.body.classList.remove('auth-pending');
    document.getElementById('authGuard')?.remove();
    if (currentRoom) renderRoomSeats();
    const savedRoomCode = localStorage.getItem('currentRoomCode');
    if (savedRoomCode && !currentRoom) {
      void window.electronAuth!.joinGameRoom(savedRoomCode)
        .then((result) => {
          if (result.success !== true) throw new Error(result.message || 'Không thể khôi phục phòng.');
          applyRoom(result);
        })
        .catch((error) => {
          localStorage.removeItem('currentRoomCode');
          showToast(error instanceof Error ? error.message : 'Không thể khôi phục phòng.');
        });
    }
  });

  window.electronAuth.onGameEvent(handleGameEvent);

  function renderRooms(): void {
    roomGrid.replaceChildren();
    const filterCounts = { all: playerRooms.length, open: 0, playing: 0, full: 0 };
    const visibleRooms = playerRooms.filter((room) => {
      const isFull = room.playerCount >= room.maxPlayers;
      if (room.status === 'PLAYING') filterCounts.playing++;
      else if (isFull) filterCounts.full++;
      else filterCounts.open++;
      return activeFilter === 'all' ||
        (activeFilter === 'playing' && room.status === 'PLAYING') ||
        (activeFilter === 'full' && isFull) ||
        (activeFilter === 'open' && room.status !== 'PLAYING' && !isFull);
    });

    for (const [filter, count] of Object.entries(filterCounts)) {
      const countElement = document.querySelector<HTMLElement>(`.filter-chip[data-filter="${filter}"] span`);
      if (countElement) countElement.textContent = String(count);
    }

    for (const room of visibleRooms) {
      const isFull = room.playerCount >= room.maxPlayers;
      const card = document.createElement('article');
      card.className = `room-card${isFull ? ' room-full' : ''}`;
      card.dataset.status = room.status === 'PLAYING' ? 'playing' : isFull ? 'full' : 'open';
      card.setAttribute('role', 'button');
      card.tabIndex = 0;

      const preview = document.createElement('div');
      preview.className = 'room-table-preview';
      const oval = document.createElement('div');
      oval.className = 'room-table-oval';
      const avatarPresets = [
        '../../assets/avatars/avatar_chibi_girl.jpg',
        '../../assets/avatars/avatar_chibi_boy.jpg',
        '../../assets/avatars/avatar_lucky_cat.jpg',
        '../../assets/avatars/avatar_chibi_ace.jpg'
      ];

      for (let index = 0; index < room.maxPlayers; index++) {
        const seat = document.createElement('span');
        seat.className = `room-preview-seat seat-position-${index + 1}`;
        if (index < room.playerCount) {
          const image = document.createElement('img');
          image.src = avatarPresets[index % avatarPresets.length];
          image.alt = '';
          seat.append(image);
          const online = document.createElement('i');
          seat.append(online);
        } else {
          seat.classList.add('empty-preview-seat');
        }
        oval.append(seat);
      }

      const deck = document.createElement('div');
      deck.className = 'room-preview-deck';
      deck.innerHTML = '<span>5</span><span>8</span><span>♠</span>';
      preview.append(oval, deck);

      const info = document.createElement('div');
      info.className = 'room-info';
      const title = document.createElement('h3');
      const roomName = typeof room.name === 'string' ? room.name.trim() : '';
      title.textContent = roomName ? `${roomName} - ${room.roomCode}` : `Phòng ${room.roomCode}`;
      card.setAttribute('aria-label', `Mở ${title.textContent}`);
      const subtitle = document.createElement('p');
      subtitle.textContent = `${room.hostId === currentUserId ? 'Chủ phòng' : 'Thành viên'} · ${room.maxPlayers === 2 ? 'Đấu đôi' : 'Đấu 4 người'}`;
      info.append(title, subtitle);

      const players = document.createElement('div');
      players.className = 'room-players';
      const seats = document.createElement('div');
      seats.className = 'room-seats';
      seats.setAttribute('aria-hidden', 'true');
      for (let index = 0; index < room.maxPlayers; index++) {
        const seat = document.createElement('span');
        seat.className = index < room.playerCount ? 'seat' : 'seat empty';
        seats.append(seat);
      }
      const count = document.createElement('span');
      count.className = 'player-count';
      count.textContent = `${room.playerCount}/${room.maxPlayers} người chơi`;
      players.append(seats, count);

      const status = document.createElement('span');
      status.className = 'room-status';
      const statusDot = document.createElement('i');
      const statusText = document.createElement('span');
      statusText.textContent = room.status === 'PLAYING' ? 'Đang chơi' : isFull ? 'Đã đầy' : 'Đang chờ';
      status.append(statusDot, statusText);

      const joinButton = document.createElement('button');
      joinButton.type = 'button';
      joinButton.className = 'join-button';
      joinButton.textContent = currentRoom?.id === room.id ? 'Mở phòng' : 'Vào phòng';
      joinButton.disabled = (room.status !== 'WAITING' && currentRoom?.id !== room.id) ||
        (room.playerCount >= room.maxPlayers && !room.isMember);
      joinButton.addEventListener('click', (event) => event.stopPropagation());
      joinButton.addEventListener('click', () => {
        if (currentRoom?.id === room.id) {
          showScreen(currentRoom.status === 'PLAYING' ? 'table' : 'waiting-room');
          return;
        }
        void openRoom(room.roomCode, joinButton);
      });

      const activateCard = () => {
        if (joinButton.disabled) return;
        if (currentRoom?.id === room.id) {
          showScreen(currentRoom.status === 'PLAYING' ? 'table' : 'waiting-room');
          return;
        }
        void openRoom(room.roomCode, joinButton);
      };
      card.addEventListener('click', activateCard);
      card.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activateCard();
        }
      });
      card.append(preview, info, players, status, joinButton);
      roomGrid.append(card);
    }

    emptyState.classList.remove('error');
    emptyState.classList.toggle('visible', visibleRooms.length === 0);
    if (visibleRooms.length === 0) {
      if (playerRooms.length) setEmptyState('Không có phòng phù hợp', 'Thử chọn bộ lọc khác để xem các phòng còn lại.');
      else setEmptyState('Bạn chưa có phòng nào', 'Chọn “Tạo phòng” hoặc “Nhập mã phòng” để bắt đầu một ván cùng bạn bè.');
    }
  }

  async function refreshMyRooms(): Promise<void> {
    if (playerRooms.length === 0) {
      emptyState.classList.remove('error');
      setEmptyState('Đang tải danh sách phòng…');
      emptyState.classList.add('visible');
    }
    try {
      playerRooms = await window.electronAuth!.listMyRooms();
      if (currentRoom && !currentRoom.name) {
        const savedRoom = playerRooms.find((room) => room.roomCode === currentRoom?.roomCode);
        if (typeof savedRoom?.name === 'string') {
          currentRoom.name = savedRoom.name;
          renderRoomSeats();
        }
      }
      renderRooms();
    } catch (error) {
      console.error('[My Rooms Error]:', error);
      setEmptyState('Chưa có phòng nào được tạo.');
      emptyState.classList.add('error', 'visible');
      showToast(error instanceof Error ? error.message : '');
    }
  }

  async function openRoom(roomCode: string, button: HTMLButtonElement): Promise<void> {
    button.disabled = true;
    try {
      const result = await window.electronAuth!.joinGameRoom(roomCode);
      if (result.success !== true) {
        showToast(result.message || 'Không thể vào phòng.');
        return;
      }
      applyRoom(result.room);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Không thể vào phòng.');
    } finally {
      button.disabled = false;
    }
  }

  filters.forEach((filter) => {
    filter.addEventListener('click', () => {
      activeFilter = filter.dataset.filter || 'all';
      filters.forEach((item) => item.classList.toggle('selected', item === filter));
      renderRooms();
    });
  });

  friendSearch.addEventListener('input', () => {
    const query = friendSearch.value.trim().toLocaleLowerCase('vi');
    document.querySelectorAll<HTMLElement>('.friend-row').forEach((row) => {
      row.classList.toggle('filtered-out', !row.dataset.name?.toLocaleLowerCase('vi').includes(query));
    });
  });

  document.querySelectorAll<HTMLButtonElement>('.action-card').forEach((button) => {
    button.addEventListener('click', () => {
      if (button.dataset.action === 'Nhập mã phòng') {
        openJoinModal();
      } else if (button.dataset.nav === 'Bảng xếp hạng') {
        showScreen('leaderboard');
      } else {
        openCreateRoomModal();
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>('.nav-item').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll<HTMLButtonElement>('.nav-item').forEach((item) => item.classList.toggle('active', item === button));
      if (button.dataset.nav === 'Bảng xếp hạng') {
        showScreen('leaderboard');
      } else if (button.dataset.nav === 'Lịch sử') {
        showScreen('history');
      } else if (button.dataset.nav === 'Sảnh chơi') {
        showScreen();
      } else {
        showToast('Cơ sở dữ liệu chưa có tính năng bạn bè.');
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-screen-target]').forEach((button) => {
    button.addEventListener('click', () => showScreen(button.dataset.screenTarget));
  });

  document.querySelectorAll<HTMLButtonElement>('[data-screen-back]').forEach((button) => {
    button.addEventListener('click', () => {
      const activeScreen = featureScreens.find((screen) => !screen.hidden)?.dataset.screen;
      if (activeScreen) showScreen();
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-unavailable]').forEach((button) => {
    button.addEventListener('click', () => showToast('Thao tác sẽ khả dụng khi có dữ liệu phòng trên máy chủ.'));
  });

  const roomSettingsForm = document.getElementById('roomSettingsForm') as HTMLFormElement;
  const roomNameInput = document.getElementById('roomNameInput') as HTMLInputElement;

  function openCreateRoomModal(): void {
    createRoomModal.hidden = false;
    roomNameInput.focus();
  }

  function closeCreateRoomModal(): void {
    createRoomModal.hidden = true;
  }

  document.getElementById('createRoomCloseButton')?.addEventListener('click', closeCreateRoomModal);
  document.getElementById('createRoomCancelButton')?.addEventListener('click', closeCreateRoomModal);
  createRoomModal.addEventListener('mousedown', (event) => {
    if (event.target === createRoomModal) closeCreateRoomModal();
  });

  roomSettingsForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submitButton = roomSettingsForm.querySelector<HTMLButtonElement>('button[type="submit"]');
    const roomName = roomNameInput.value.trim();
    const maxPlayers = Number(roomCapacity.value);

    if (!roomName) {
      roomNameInput.focus();
      showToast('Vui lòng nhập tên phòng.');
      return;
    }

    if (submitButton) submitButton.disabled = true;
    try {
      const room = await window.electronAuth!.createRoom(roomName, maxPlayers);
      const joined = await window.electronAuth!.joinGameRoom(room.roomCode);
      if (joined.success !== true) throw new Error(joined.message || 'Không thể vào phòng vừa tạo.');
      closeCreateRoomModal();
      applyRoom(joined.room);
      if (currentRoom) {
        currentRoom.name = room.name;
        renderRoomSeats();
      }
      void refreshMyRooms();
      showToast(`Đã tạo phòng ${room.roomCode}.`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Không thể tạo phòng. Vui lòng thử lại.');
    } finally {
      if (submitButton) submitButton.disabled = false;
    }
  });

  const joinRoomForm = document.getElementById('joinRoomForm') as HTMLFormElement;
  const joinRoomModal = document.getElementById('joinRoomModal') as HTMLDivElement;
  const joinCodeInput = document.getElementById('joinRoomCodeInput') as HTMLInputElement;
  const joinRoomKeypad = document.getElementById('joinRoomKeypad') as HTMLDivElement;

  joinRoomKeypad.addEventListener('click', (event) => {
    const keyButton = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!keyButton) return;

    if (keyButton.dataset.keypadAction === 'clear') {
      joinCodeInput.value = '';
    } else if (keyButton.dataset.keypadAction === 'backspace') {
      joinCodeInput.value = joinCodeInput.value.slice(0, -1);
    } else if (keyButton.dataset.keypadValue &&
      joinCodeInput.value.length < Math.min(joinCodeInput.maxLength, 6)) {
      joinCodeInput.value += keyButton.dataset.keypadValue;
    }

    joinCodeInput.focus();
  });

  function openJoinModal(): void {
    joinRoomModal.hidden = false;
    joinCodeInput.focus();
  }

  function closeJoinModal(): void {
    joinRoomModal.hidden = true;
    joinCodeInput.value = '';
  }

  document.getElementById('joinRoomCloseButton')?.addEventListener('click', closeJoinModal);
  document.getElementById('joinRoomCancelButton')?.addEventListener('click', closeJoinModal);
  joinRoomModal.addEventListener('mousedown', (event) => {
    if (event.target === joinRoomModal) closeJoinModal();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (!joinRoomModal.hidden) closeJoinModal();
      if (!createRoomModal.hidden) closeCreateRoomModal();
    }
  });

  joinRoomForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const codeInput = document.getElementById('joinRoomCodeInput') as HTMLInputElement;
    const code = codeInput.value.trim().toUpperCase();
    const button = joinRoomForm.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!code) return;
    if (button) button.disabled = true;
    try {
      const result = await window.electronAuth!.joinGameRoom(code);
      if (result.success !== true) {
        showToast(result.message || 'Không thể tham gia phòng.');
        return;
      }
      closeJoinModal();
      applyRoom(result.room);
      showToast(`Đã vào phòng ${code}.`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Không thể tham gia phòng.');
    } finally {
      if (button) button.disabled = false;
    }
  });

  document.getElementById('readyButton')?.addEventListener('click', async () => {
    const myPlayer = currentRoom?.players.find((player) => player.id === currentUserId);
    try {
      const result = await window.electronAuth!.setGameReady(!myPlayer?.isReady);
      if (result.success === false) showToast(String(result.message || 'Không thể đổi trạng thái sẵn sàng.'));
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Không thể kết nối game server.');
    }
  });

  document.getElementById('startGameButton')?.addEventListener('click', async () => {
    try {
      const result = await window.electronAuth!.startGame();
      if (result.success === false) showToast(String(result.message || 'Chưa thể bắt đầu ván.'));
      else if (result.waitingForReady === true) showToast(String(result.message || 'Đã nhắc người chơi sẵn sàng.'));
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Không thể bắt đầu ván.');
    }
  });

  document.getElementById('playCardsButton')?.addEventListener('click', async () => {
    try {
      const result = await window.electronAuth!.playCards([...selectedCards]);
      if (result.success === false) showToast(String(result.message || 'Bài đánh không hợp lệ.'));
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Không thể đánh bài.');
    }
  });

  document.getElementById('passTurnButton')?.addEventListener('click', async () => {
    try {
      const result = await window.electronAuth!.passTurn();
      if (result.success === false) showToast(String(result.message || 'Không thể bỏ lượt.'));
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Không thể bỏ lượt.');
    }
  });

  document.getElementById('copyRoomCodeButton')?.addEventListener('click', async () => {
    if (!currentRoom) return;
    try {
      await navigator.clipboard.writeText(currentRoom.roomCode);
      showToast('Đã sao chép mã phòng.');
    } catch {
      showToast(`Mã phòng: ${currentRoom.roomCode}`);
    }
  });

  const chatForm = document.getElementById('chatForm') as HTMLFormElement;
  const chatInput = document.getElementById('chatMessageInput') as HTMLInputElement;
  chatForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const message = chatInput.value.trim();
    if (!message || !currentRoom || chatSendPending) return;

    chatSendPending = true;
    renderChatMessages();
    try {
      const result = await window.electronAuth!.sendRoomChatMessage(message);
      if (result.success !== true) {
        showToast(String(result.message || 'Không thể gửi tin nhắn.'));
        return;
      }
      chatInput.value = '';
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Không thể gửi tin nhắn.');
    } finally {
      chatSendPending = false;
      renderChatMessages();
      if (currentRoom) chatInput.focus();
    }
  });

  async function leaveRoom(): Promise<void> {
    let leftRoom = false;
    try {
      await window.electronAuth!.leaveGameRoom();
      leftRoom = true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Không thể rời phòng.');
    }
    if (!leftRoom) return;
    currentRoom = null;
    myCards = [];
    selectedCards.clear();
    playerCardCounts = {};
    currentTurnPlayerId = '';
    setChatHistory([]);
    localStorage.removeItem('currentRoomCode');
    showScreen();
  }

  function confirmLeaveRoom(): void {
    const roomCode = currentRoom?.roomCode;
    const message = roomCode
      ? `Bạn có chắc chắn muốn rời phòng ${roomCode} không?`
      : 'Bạn có chắc chắn muốn rời phòng không?';
    if (window.confirm(message)) void leaveRoom();
  }

  document.getElementById('leaveWaitingRoomButton')?.addEventListener('click', confirmLeaveRoom);
  document.getElementById('leaveTableButton')?.addEventListener('click', confirmLeaveRoom);
  document.getElementById('returnToLobbyFromTableButton')?.addEventListener('click', () => showScreen());

  document.querySelectorAll<HTMLButtonElement>('.period-button').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll<HTMLButtonElement>('.period-button').forEach((item) => item.classList.toggle('selected', item === button));
      showToast('Chưa có lịch sử trận đấu để tính thứ hạng.');
    });

    refreshHistoryButton.addEventListener('click', () => void refreshMatchHistory());
  refreshLeaderboardButton.addEventListener('click', () => void refreshLeaderboard(activeLeaderboardPeriod));
  periodButtons.forEach((button) => {
    button.addEventListener('click', () => {
      const period = button.dataset.period;
      if (period === 'week' || period === 'month' || period === 'all') {
        void refreshLeaderboard(period);
      }
    });
  });
  gameOverLobbyButton.addEventListener('click', () => {
    closeGameOverModal();
    showScreen();
  });
  gameOverLeaderboardButton.addEventListener('click', () => {
    closeGameOverModal();
    showScreen('leaderboard');
  });
  gameOverHistoryButton.addEventListener('click', () => {
    closeGameOverModal();
    showScreen('history');
  });
  });

  document.querySelectorAll<HTMLButtonElement>('.friend-message').forEach((button) => {
    button.addEventListener('click', () => {
      const name = button.closest<HTMLElement>('.friend-row')?.dataset.name;
      showToast(`Mở trò chuyện với ${name || 'bạn bè'}...`);
    });
  });

  document.querySelectorAll<HTMLButtonElement>('.friend-more').forEach((button) => {
    button.addEventListener('click', () => {
      const name = button.closest<HTMLElement>('.friend-row')?.dataset.name;
      showToast(`Tùy chọn của ${name || 'bạn bè'}`);
    });
  });

  document.getElementById('notificationButton')?.addEventListener('click', () => showToast('Cơ sở dữ liệu chưa có dữ liệu thông báo.'));
  const profileButton = document.getElementById('profileButton') as HTMLButtonElement;
  const profileMenu = document.getElementById('profileMenu') as HTMLDivElement;
  function setProfileMenu(open: boolean): void {
    profileMenu.hidden = !open;
    profileButton.setAttribute('aria-expanded', String(open));
  }
  profileButton.addEventListener('click', (event) => {
    event.stopPropagation();
    setProfileMenu(Boolean(profileMenu.hidden));
  });
  document.addEventListener('click', (event) => {
    if (!profileMenu.hidden && !profileMenu.contains(event.target as Node)) setProfileMenu(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !profileMenu.hidden) {
      setProfileMenu(false);
      profileButton.focus();
    }
  });
  document.getElementById('addFriendButton')?.addEventListener('click', () => showToast('Tính năng thêm bạn sẽ sớm có mặt!'));

  document.getElementById('logoutButton')?.addEventListener('click', async () => {
    try {
      await window.electronAuth?.logout();
      redirectToLogin();
    } catch {
      showToast('Không thể đăng xuất lúc này. Vui lòng thử lại.');
    }
  });

  document.getElementById('btnMinimize')?.addEventListener('click', () => window.electronWindow?.minimize());
  document.getElementById('btnMaximize')?.addEventListener('click', () => window.electronWindow?.maximize());
  document.getElementById('btnClose')?.addEventListener('click', () => window.electronWindow?.close());

  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      friendSearch.focus();
    }
  });

  // Phần của Nam: Thả cảm xúc (React) & Hiển thị hiệu ứng bàn chơi
  function showPlayerReaction(seatNumber: number, emoji: string): void {
    const bubble = document.querySelector<HTMLElement>(`.react-bubble[data-react-seat="${seatNumber}"]`);
    if (!bubble) return;

    bubble.textContent = emoji;
    bubble.hidden = false;
    bubble.style.animation = 'none';
    void bubble.offsetWidth;
    bubble.style.animation = 'react-pop-fade 2.5s ease forwards';

    setTimeout(() => {
      bubble.hidden = true;
    }, 2500);
  }

  function updateSeatTurnHighlight(activeSeatNumber: number): void {
    document.querySelectorAll<HTMLElement>('.table-seat[data-room-seat]').forEach((seat) => {
      seat.classList.toggle('active-turn', Number(seat.dataset.roomSeat) === activeSeatNumber);
    });
  }

  function updateSeatCardCount(seatNumber: number, count: number): void {
    const badge = document.querySelector<HTMLElement>(`.seat-card-count[data-card-count="${seatNumber}"]`);
    if (!badge) return;
    badge.textContent = `${count} lá`;
    badge.hidden = count <= 0;
  }

  function setSeatPassedStatus(seatNumber: number, passed: boolean): void {
    const badge = document.querySelector<HTMLElement>(`.seat-status-badge[data-status-seat="${seatNumber}"]`);
    if (!badge) return;
    badge.hidden = !passed;
  }

  document.querySelectorAll<HTMLButtonElement>('.react-btn[data-emoji]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const emoji = btn.dataset.emoji;
      if (!emoji) return;
      // Hiển thị ngay bong bóng cảm xúc ở ghế của mình (vị trí 1)
      showPlayerReaction(1, emoji);
      // Gửi qua chat phòng để mọi người thấy ngay lập tức
      const chatInput = document.getElementById('chatMessageInput') as HTMLInputElement | null;
      const chatForm = document.getElementById('chatForm') as HTMLFormElement | null;
      if (chatInput && chatForm && !chatInput.disabled) {
        chatInput.value = emoji;
        chatForm.requestSubmit();
      }
    });
  });

  // Gắn ra window để dễ gọi hoặc test trực tiếp
  Object.assign(window, {
    showPlayerReaction,
    updateSeatTurnHighlight,
    updateSeatCardCount,
    setSeatPassedStatus
  });
});

export {};
