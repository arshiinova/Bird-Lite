(() => {
  'use strict';

  if (window.__igChatReelCarouselLoaded) return;
  window.__igChatReelCarouselLoaded = true;

  const THREAD_PATH_RE = /^\/direct\/t\//;
  const POST_PATH_RE = /^\/(p|reel)\//;
  const MAX_SCROLL_ATTEMPTS = 8;
  const SCROLL_STEP_PX = 380;
  const NAV_COOLDOWN_MS = 3000;
  const DEFAULT_EMOJIS = ['❤️', '😂', '😮', '😢', '😡', '👍'];
  const ERROR_LOG_KEY = '__ig_crc_logs_v1';
  const ERROR_LOG_MAX = 50;

  function safeRoute() {
    if (isThreadUrl()) return '/direct/t/<id>';
    if (isPostUrl()) return '/post/<id>';
    return location.pathname.slice(0, 40);
  }

  function recordError(code, errOrMsg, meta = {}) {
    try {
      const msg = errOrMsg instanceof Error
        ? `${errOrMsg.name}: ${errOrMsg.message}`
        : String(errOrMsg || code);
      const stack = errOrMsg instanceof Error && errOrMsg.stack
        ? errOrMsg.stack.split('\n').slice(0, 4).join('\n')
        : '';
      const entry = {
        ts: new Date().toISOString(),
        code,
        msg: msg.slice(0, 240),
        route: safeRoute(),
        meta
      };
      if (stack) entry.stack = stack.slice(0, 500);

      let list = [];
      try {
        const raw = localStorage.getItem(ERROR_LOG_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) list = parsed;
        }
      } catch {}
      list.push(entry);
      if (list.length > ERROR_LOG_MAX) list = list.slice(-ERROR_LOG_MAX);
      localStorage.setItem(ERROR_LOG_KEY, JSON.stringify(list));
      console.warn(`[IG-CRC:${code}]`, entry.msg, meta);
    } catch {}
  }

  function isOwnErrorSource(source, stack) {
    const s = `${source || ''}\n${stack || ''}`;
    return /chrome-extension:\/\/|ig-chat-reel-carousel|content\.js/i.test(s);
  }

  window.addEventListener('error', (event) => {
    if (!isOwnErrorSource(event.filename, event.error?.stack)) return;
    recordError('runtime_error', event.error || event.message, {
      line: event.lineno || 0,
      col: event.colno || 0
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const stack = reason instanceof Error ? reason.stack : '';
    if (!isOwnErrorSource('', stack)) return;
    recordError('unhandled_rejection', reason);
  });

  const EMOJI_UNIT = '\\p{Extended_Pictographic}(?:\\p{Emoji_Modifier}|\\uFE0F)?';
  const EMOJI_RE = new RegExp(
    `(?:[#*0-9]\\uFE0F?\\u20E3|\\p{Regional_Indicator}{2}|${EMOJI_UNIT}(?:\\u200D${EMOJI_UNIT})*)`,
    'gu'
  );

  const state = {
    inChatReel: false,
    modalOpened: false,
    switching: false,
    commentsOpen: false,
    actionBusy: false,
    syncingEmojis: false,
    syncToken: 0,
    pendingResync: false,
    sessionToken: 0,
    sidebarMissingSession: -1,
    customEmojis: null,
    activeEmoji: null,
    friendReaction: null,
    threadPath: null,
    currentBtn: null,
    currentImgKey: null,
    currentTop: 0,
    currentSender: null,
    partnerUsername: null,
    selfUsername: null,
    scrollContainer: null,
    toastTimer: null,
    navCooldownUntil: 0,
    navCooldownTimer: null,
    rafPending: false
  };

  function isThreadUrl(pathname = location.pathname) {
    return THREAD_PATH_RE.test(pathname);
  }

  function isPostUrl(pathname = location.pathname) {
    return POST_PATH_RE.test(pathname);
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function nextFrame() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  function getPosterImg(cardBtn) {
    const imgs = Array.from(cardBtn.querySelectorAll('img'));
    if (imgs.length === 0) return null;

    // Pick the largest image in the card to ignore the 35x35 creator avatar.
    // Compare layout size, natural size, or attr size separately so scales never mix.
    const pickMax = (measure) => {
      let best = null;
      let bestVal = 0;
      for (const img of imgs) {
        const val = measure(img);
        if (val > bestVal) {
          best = img;
          bestVal = val;
        }
      }
      return { best, bestVal };
    };

    const byRect = pickMax((img) => {
      const r = img.getBoundingClientRect();
      return r.width * r.height;
    });
    if (byRect.best && byRect.bestVal >= 64 * 64) return byRect.best;

    const byNat = pickMax((img) => (img.naturalWidth || 0) * (img.naturalHeight || 0));
    if (byNat.best) return byNat.best;

    if (byRect.best) return byRect.best;

    const byAttr = pickMax((img) => (
      (Number.parseFloat(img.getAttribute('width') || '0') || 0) *
      (Number.parseFloat(img.getAttribute('height') || '0') || 0)
    ));
    if (byAttr.best) return byAttr.best;

    const withSrc = imgs.filter((img) => img.currentSrc || img.getAttribute('src'));
    return withSrc[withSrc.length - 1] || imgs[imgs.length - 1] || null;
  }

  function getImgKey(cardBtn) {
    const img = getPosterImg(cardBtn);
    if (!img) return null;
    const raw = img.currentSrc || img.getAttribute('src') || '';
    if (!raw) return null;
    try {
      const url = new URL(raw, location.origin);
      return url.pathname;
    } catch {
      return raw.split('?')[0];
    }
  }

  function getCardArticle(cardBtn) {
    if (!cardBtn) return null;
    const direct = cardBtn.closest('div[role="article"]');
    if (direct) return direct;
    // Replied-reel quoted thumbnails sit next to the reply's article inside a role="group".
    const group = cardBtn.closest('div[role="group"]');
    return group?.querySelector('div[role="article"]') || null;
  }

  function isRepliedReelCard(cardBtn) {
    if (!cardBtn) return false;
    return !cardBtn.closest('div[role="article"]') && Boolean(cardBtn.closest('div[role="group"]'));
  }

  function readRepliedReelHeader(cardBtn) {
    const group = cardBtn?.closest('div[role="group"]');
    if (!group) return '';
    for (const span of group.querySelectorAll('span[dir="auto"]')) {
      if (span.closest('div[role="article"]')) continue;
      const t = (span.textContent || '').trim();
      if (/replied to/i.test(t)) return t;
    }
    return '';
  }

  function isClipThumbnailButton(btn) {
    if (!btn || !btn.querySelector('svg[aria-label="Clip"]')) return false;
    // Skip outer wrapper buttons when IG nests two role="button" elements on a replied-reel preview.
    const nestedButtons = Array.from(btn.querySelectorAll('div[role="button"]'));
    if (nestedButtons.some((inner) => inner !== btn && inner.querySelector('svg[aria-label="Clip"]'))) {
      return false;
    }
    return true;
  }

  function getReelCards() {
    const seen = new Set();
    const cards = [];

    // 1. Standalone shared Reel cards inside div[role="article"]
    for (const article of document.querySelectorAll('div[role="article"]')) {
      if (!article.querySelector('svg[aria-label="Clip"]')) continue;
      const btn = Array.from(article.querySelectorAll('div[role="button"]')).find(isClipThumbnailButton);
      if (btn && !seen.has(btn)) {
        seen.add(btn);
        cards.push(btn);
      }
    }

    // 2. Quoted/replied Reel previews sitting beside a reply div[role="article"] inside div[role="group"]
    for (const group of document.querySelectorAll('div[role="group"]')) {
      if (group.getAttribute('aria-label') === 'Message actions') continue;
      if (!group.querySelector('svg[aria-label="Clip"]')) continue;
      for (const btn of group.querySelectorAll('div[role="button"]')) {
        if (btn.closest('div[role="article"]')) continue;
        if (isClipThumbnailButton(btn) && !seen.has(btn)) {
          seen.add(btn);
          cards.push(btn);
        }
      }
    }

    // Sort strictly by vertical visual order: top (older) -> bottom (newer).
    cards.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    return cards;
  }

  function findScrollContainer(startEl) {
    let el = startEl?.parentElement || null;
    while (el && el !== document.body) {
      const style = window.getComputedStyle(el);
      const scrollable = (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
        el.scrollHeight > el.clientHeight + 20;
      if (scrollable) return el;
      el = el.parentElement;
    }
    return null;
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
  }

  function getActiveDialog() {
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
    // Always target the Reel modal, never the emoji picker or small Share/Unsend popups.
    const videoDialog = dialogs.find((d) => d.querySelector('[role="group"][aria-label="Video player"]'));
    if (videoDialog) return videoDialog;

    const nonEmoji = dialogs.filter((d) => !d.querySelector('svg[aria-label="Choose an emoji"]'));
    const withVideo = nonEmoji.find((d) => d.querySelector('video'));
    if (withVideo) return withVideo;

    if (isPostUrl()) {
      const postDialog = nonEmoji.find((d) => d.querySelector('article, [role="list"]'));
      if (postDialog) return postDialog;
    }

    return null;
  }

  function getEmojiPickerDialog() {
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
    return dialogs.find((d) => d.querySelector('svg[aria-label="Choose an emoji"]')) || null;
  }

  function findCloseButton() {
    const hasCloseIcon = (el) => Boolean(el.querySelector('svg[aria-label="Close"]')) && isElementVisible(el);
    const dialog = getActiveDialog();
    if (dialog) {
      const inDialog = Array.from(dialog.querySelectorAll('div[role="button"], button')).find(hasCloseIcon);
      if (inDialog) return inDialog;
    }
    // IG often portals the modal's top-right Close icon as a sibling of [role="dialog"], outside main/nav.
    const buttons = Array.from(document.querySelectorAll('div[role="button"], button'));
    return buttons.find((el) => {
      if (el.closest('main') || el.closest('nav') || el.closest('[aria-label="Thread list"]') || el.closest('#ig-crc-panel')) return false;
      return hasCloseIcon(el);
    }) || null;
  }

  function getSelfUsername() {
    const heading = document.querySelector('[aria-label="Thread list"] h2');
    const text = heading?.textContent?.trim();
    return text || null;
  }

  function getPartnerUsername() {
    const link = document.querySelector('main a[aria-label^="Open the profile page of "]');
    if (link) {
      const label = link.getAttribute('aria-label') || '';
      const parsed = label.replace(/^Open the profile page of\s+/, '').trim();
      if (parsed) return parsed;

      const href = link.getAttribute('href') || '';
      const match = href.match(/^\/([^/?#]+)/);
      if (match) return match[1];
    }
    return null;
  }

  function dispatchHover(el) {
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = rect.width > 0 ? rect.left + Math.min(20, rect.width / 2) : 0;
    const cy = rect.height > 0 ? rect.top + Math.min(20, rect.height / 2) : 0;
    const base = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy };
    el.dispatchEvent(new PointerEvent('pointerover', { ...base, pointerType: 'mouse' }));
    el.dispatchEvent(new PointerEvent('pointerenter', { ...base, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseover', base));
    el.dispatchEvent(new MouseEvent('mouseenter', base));
    el.dispatchEvent(new PointerEvent('pointermove', { ...base, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mousemove', base));
  }

  function pressElement(el) {
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = rect.width > 0 ? rect.left + rect.width / 2 : 0;
    const cy = rect.height > 0 ? rect.top + rect.height / 2 : 0;
    const base = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0 };
    el.dispatchEvent(new PointerEvent('pointerover', { ...base, pointerType: 'mouse' }));
    el.dispatchEvent(new PointerEvent('pointerenter', { ...base, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseover', base));
    el.dispatchEvent(new MouseEvent('mouseenter', base));
    el.dispatchEvent(new PointerEvent('pointerdown', { ...base, pointerType: 'mouse', buttons: 1 }));
    el.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
    el.dispatchEvent(new PointerEvent('pointerup', { ...base, pointerType: 'mouse', buttons: 0 }));
    el.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 }));
    el.click();
  }

  function getMessageActionsGroup(article) {
    if (!article) return null;
    let node = article;
    for (let depth = 0; depth < 3 && node?.parentElement; depth++) {
      const group = node.parentElement.querySelector('div[role="group"][aria-label="Message actions"]');
      if (group) return group;
      node = node.parentElement;
    }
    return null;
  }

  function parseSenderFromLabel(label) {
    const match = label?.match(/message from\s+(.+)$/i);
    return match ? match[1].trim() : null;
  }

  function detectSender(cardBtn) {
    const selfUser = getSelfUsername() || state.selfUsername;
    const partnerUser = getPartnerUsername() || state.partnerUsername;

    if (selfUser) state.selfUsername = selfUser;
    if (partnerUser) state.partnerUsername = partnerUser;

    // For a replied-reel card, parse the original reel sender from "<who> replied to <whom>".
    if (isRepliedReelCard(cardBtn)) {
      const header = readRepliedReelHeader(cardBtn);
      if (/replied to you\b/i.test(header)) {
        return {
          isMe: true,
          username: selfUser,
          display: 'You',
          subtitle: `Sent by you${selfUser ? ` (@${selfUser})` : ''}`
        };
      }
      if (/replied to yourself\b/i.test(header)) {
        return {
          isMe: true,
          username: selfUser,
          display: 'You',
          subtitle: `Sent by you${selfUser ? ` (@${selfUser})` : ''}`
        };
      }
      const match = header.match(/replied to\s+(.+)$/i);
      if (match) {
        const targetName = match[1].trim();
        return {
          isMe: false,
          username: targetName,
          display: `@${targetName}`,
          subtitle: `Sent by @${targetName}`
        };
      }
    }

    const article = getCardArticle(cardBtn);

    // Signal 1: Exact sender name embedded in Instagram's Message actions aria-label.
    const actionsGroup = getMessageActionsGroup(article);
    const actionBtn = actionsGroup?.querySelector('div[role="button"][aria-label*="message from "]');
    const fromLabel = parseSenderFromLabel(actionBtn?.getAttribute('aria-label'));

    if (fromLabel) {
      const isMe = Boolean(selfUser && fromLabel.toLowerCase() === selfUser.toLowerCase());
      return {
        isMe,
        username: fromLabel,
        display: isMe ? 'You' : `@${fromLabel}`,
        subtitle: isMe ? `Sent by you${selfUser ? ` (@${selfUser})` : ''}` : `Sent by @${fromLabel}`
      };
    }

    // Signal 2: Horizontal alignment fallback inside the DM row.
    if (article) {
      const row = article.parentElement?.parentElement || article.parentElement;
      const aRect = article.getBoundingClientRect();
      const rRect = row?.getBoundingClientRect();
      if (rRect && rRect.width > 100 && aRect.width > 0) {
        const isRight = (aRect.left + aRect.width / 2) > (rRect.left + rRect.width / 2);
        if (isRight) {
          return {
            isMe: true,
            username: selfUser,
            display: 'You',
            subtitle: `Sent by you${selfUser ? ` (@${selfUser})` : ''}`
          };
        }
        return {
          isMe: false,
          username: partnerUser,
          display: partnerUser ? `@${partnerUser}` : 'Them',
          subtitle: partnerUser ? `Sent by @${partnerUser}` : 'Sent by chat partner'
        };
      }
    }

    return {
      isMe: false,
      username: partnerUser,
      display: partnerUser ? `@${partnerUser}` : 'Chat Reel',
      subtitle: 'Sender unknown'
    };
  }

  function findRightSidebar() {
    const dialog = getActiveDialog();
    if (!dialog) return null;

    const anchor = dialog.querySelector('[role="group"][aria-label="Video player"]')
      || dialog.querySelector('video');
    if (!anchor) return null;

    // Walk up from the video container until a sibling contains the comments sidebar.
    let node = anchor;
    while (node && node !== dialog && node.parentElement && node.parentElement !== dialog) {
      const parent = node.parentElement;
      const siblings = Array.from(parent.children).filter((child) => child !== node);
      for (const sibling of siblings) {
        const rect = sibling.getBoundingClientRect();
        if (rect.width < 220 || rect.height < 220) continue;
        if (sibling.querySelector('[role="banner"], [role="list"], form')) {
          return sibling;
        }
      }
      node = parent;
    }

    return null;
  }

  function findModalBoxBounds() {
    const dialog = getActiveDialog();
    if (!dialog) return null;

    const videoGroup = dialog.querySelector('[role="group"][aria-label="Video player"]');
    const sidebar = findRightSidebar();

    if (videoGroup && sidebar) {
      const vRect = videoGroup.getBoundingClientRect();
      const sRect = sidebar.getBoundingClientRect();
      if (vRect.width > 50 && sRect.width > 50) {
        return {
          left: Math.max(0, Math.min(vRect.left, sRect.left)),
          top: Math.max(0, Math.min(vRect.top, sRect.top)),
          right: Math.min(window.innerWidth, Math.max(vRect.right, sRect.right)),
          bottom: Math.min(window.innerHeight, Math.max(vRect.bottom, sRect.bottom))
        };
      }
    }

    if (videoGroup) {
      const vRect = videoGroup.getBoundingClientRect();
      if (vRect.width > 50 && vRect.height > 50) {
        return {
          left: Math.max(0, vRect.left),
          top: Math.max(0, vRect.top),
          right: Math.min(window.innerWidth, vRect.right),
          bottom: Math.min(window.innerHeight, vRect.bottom)
        };
      }
    }

    return null;
  }

  function buildUI() {
    const backdrop = document.createElement('div');
    backdrop.id = 'ig-crc-backdrop';

    const nav = document.createElement('div');
    nav.id = 'ig-chat-reel-nav';

    const closeBtn = document.createElement('button');
    closeBtn.id = 'ig-crc-close';
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close reel');
    closeBtn.title = 'Close';
    closeBtn.textContent = '×';

    const prevBtn = document.createElement('button');
    prevBtn.id = 'ig-crc-prev';
    prevBtn.className = 'ig-crc-btn';
    prevBtn.type = 'button';
    prevBtn.setAttribute('aria-label', 'Previous (older) chat reel');
    prevBtn.title = 'Older reel (←)';
    prevBtn.textContent = '‹';

    const nextBtn = document.createElement('button');
    nextBtn.id = 'ig-crc-next';
    nextBtn.className = 'ig-crc-btn';
    nextBtn.type = 'button';
    nextBtn.setAttribute('aria-label', 'Next (newer) chat reel');
    nextBtn.title = 'Newer reel (→)';
    nextBtn.textContent = '›';

    nav.append(closeBtn, prevBtn, nextBtn);

    // Custom overlay panel covering IG's right comments sidebar
    const panel = document.createElement('aside');
    panel.id = 'ig-crc-panel';

    const header = document.createElement('div');
    header.id = 'ig-crc-panel-header';

    const senderWrap = document.createElement('div');
    senderWrap.id = 'ig-crc-sender';
    const senderDot = document.createElement('span');
    senderDot.id = 'ig-crc-sender-dot';
    const senderHeaderText = document.createElement('span');
    senderHeaderText.textContent = 'Chat Reel';
    senderWrap.append(senderDot, senderHeaderText);

    const commentsToggle = document.createElement('button');
    commentsToggle.id = 'ig-crc-comments-toggle';
    commentsToggle.type = 'button';
    commentsToggle.textContent = 'Comments';

    header.append(senderWrap, commentsToggle);

    const body = document.createElement('div');
    body.id = 'ig-crc-panel-body';

    // Card 1: Sender details
    const senderCard = document.createElement('div');
    senderCard.className = 'ig-crc-card';
    const senderLabel = document.createElement('div');
    senderLabel.className = 'ig-crc-label';
    senderLabel.textContent = 'Sent By';
    const senderMain = document.createElement('div');
    senderMain.className = 'ig-crc-meta-sender';
    senderMain.textContent = 'Chat Reel';
    const senderSub = document.createElement('div');
    senderSub.className = 'ig-crc-meta-sub';
    senderSub.textContent = '';
    senderCard.append(senderLabel, senderMain, senderSub);

    // Card 2: Emoji reaction row
    const reactCard = document.createElement('div');
    reactCard.className = 'ig-crc-card';
    const reactLabel = document.createElement('div');
    reactLabel.className = 'ig-crc-label';
    reactLabel.textContent = 'React to Reel';
    const emojiRow = document.createElement('div');
    emojiRow.id = 'ig-crc-emoji-row';

    // Reaction status boxes: Your reaction vs Friend's reaction
    const reactSummary = document.createElement('div');
    reactSummary.id = 'ig-crc-react-summary';

    const myReactBox = document.createElement('div');
    myReactBox.className = 'ig-crc-react-box';
    const myReactWho = document.createElement('span');
    myReactWho.className = 'ig-crc-react-who';
    myReactWho.textContent = 'You';
    const myReactVal = document.createElement('span');
    myReactVal.className = 'ig-crc-react-val';
    myReactVal.textContent = 'None';
    myReactBox.append(myReactWho, myReactVal);

    const friendReactBox = document.createElement('div');
    friendReactBox.className = 'ig-crc-react-box is-friend';
    const friendReactWho = document.createElement('span');
    friendReactWho.className = 'ig-crc-react-who';
    friendReactWho.textContent = 'Friend';
    const friendReactVal = document.createElement('span');
    friendReactVal.className = 'ig-crc-react-val';
    friendReactVal.textContent = 'None';
    friendReactBox.append(friendReactWho, friendReactVal);

    reactSummary.append(myReactBox, friendReactBox);
    reactCard.append(reactLabel, emojiRow, reactSummary);

    body.append(senderCard, reactCard);
    panel.append(header, body);

    const veil = document.createElement('div');
    veil.id = 'ig-crc-veil';
    const spinner = document.createElement('div');
    spinner.className = 'ig-crc-spinner';
    const veilLabel = document.createElement('div');
    veilLabel.textContent = 'Loading reel...';
    veil.append(spinner, veilLabel);

    const toast = document.createElement('div');
    toast.id = 'ig-crc-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');

    document.body.append(backdrop, panel, veil, nav, toast);

    return {
      backdrop,
      nav,
      closeBtn,
      prevBtn,
      nextBtn,
      panel,
      senderHeaderText,
      senderMain,
      senderSub,
      commentsToggle,
      emojiRow,
      emojiBtns: [],
      myReactBox,
      myReactVal,
      friendReactBox,
      friendReactWho,
      friendReactVal,
      veil,
      veilLabel,
      toast
    };
  }

  const ui = buildUI();

  function extractEmojisFromElement(el) {
    const label = (el.getAttribute('aria-label') || '').trim();
    const text = (el.textContent || '').trim();
    const imgAlts = Array.from(el.querySelectorAll('img[alt]'))
      .map((img) => (img.getAttribute('alt') || '').trim())
      .filter(Boolean)
      .join(' ');

    const combined = `${text} ${imgAlts}`.trim();
    const matches = combined.match(EMOJI_RE) || label.match(EMOJI_RE) || [];
    return { matches, text, label, imgAlts };
  }

  function isSafeReactionCandidate(el, cardBtn) {
    if (!el || el === cardBtn || cardBtn.contains(el) || el.contains(cardBtn)) return false;
    if (el.closest('div[role="group"][aria-label="Message actions"]')) return false;
    if (el.closest('#ig-crc-panel')) return false;
    if (el.closest('[role="dialog"]')) return false;
    if (el.querySelector('a[href], video, svg[aria-label="Clip"]')) return false;
    // Skip any wrapper that spans an entire message article.
    if (el.querySelector('div[role="article"]')) return false;
    return true;
  }

  function readFriendReaction(cardBtn, myEmoji) {
    const article = getCardArticle(cardBtn);
    if (!article) return null;

    // Instagram places the DM reaction pill in article, p1, p2 (row), or a tiny row right after p2.
    const p1 = article.parentElement;
    const p2 = p1?.parentElement;
    const nextRow = p2?.nextElementSibling && !p2.nextElementSibling.querySelector('div[role="article"]')
      ? p2.nextElementSibling
      : null;
    const p3 = p2?.parentElement;
    const nextP3Row = p3?.nextElementSibling && !p3.nextElementSibling.querySelector('div[role="article"]')
      ? p3.nextElementSibling
      : null;

    const scopes = [article, p1, p2, nextRow, nextP3Row].filter(Boolean);
    const seen = new Set();
    const candidates = [];

    for (const scope of scopes) {
      // Check interactive buttons, labeled reaction elements, and compact leaf emoji pills.
      const nodes = scope.querySelectorAll(
        'div[role="button"], button, [aria-label*="react" i], [role="listitem"], span'
      );
      for (const el of nodes) {
        if (seen.has(el)) continue;
        seen.add(el);
        if (!isSafeReactionCandidate(el, cardBtn)) continue;

        const { matches, text, label, imgAlts } = extractEmojisFromElement(el);
        if (matches.length === 0 || matches.length > 6) continue;

        const rect = el.getBoundingClientRect();
        // Reaction pills are compact chips (skip full bubbles/rows when laid out).
        if (rect.height > 48 || rect.width > 180) continue;

        const stripped = `${text} ${imgAlts}`.replace(EMOJI_RE, '').replace(/[\d\s,+•·\uFE0F\u200D]+/g, '').trim();
        const looksLikeReactionPill =
          /react/i.test(label) ||
          (stripped === '' && el.children.length <= 6);
        if (!looksLikeReactionPill) continue;

        // Deduplicate nested elements inside the same pill: prefer the interactive button/labeled parent.
        const parentBtn = el.parentElement?.closest('div[role="button"], button, [aria-label*="react" i]');
        if (parentBtn && parentBtn !== el && scope.contains(parentBtn) && isSafeReactionCandidate(parentBtn, cardBtn)) {
          continue;
        }

        const countMatch = text.match(/\b(\d+)\b/) || label.match(/\b(\d+)\b/);
        const totalCount = countMatch ? Number.parseInt(countMatch[1], 10) : matches.length;
        candidates.push({ emojis: matches, totalCount, label, text });
      }
    }

    if (candidates.length === 0) {
      console.debug('[Bird Lite] No reaction pill found for card');
      return null;
    }

    const unique = [];
    let maxCount = 0;
    let totalEmojisAcrossPills = 0;
    for (const c of candidates) {
      if (c.totalCount > maxCount) maxCount = c.totalCount;
      totalEmojisAcrossPills += c.emojis.length;
      for (const e of c.emojis) {
        if (!unique.includes(e)) unique.push(e);
      }
    }

    if (myEmoji) {
      const others = unique.filter((e) => e !== myEmoji);
      if (others.length > 0) return others.join(' ');
      // Same emoji reacted by both users when count >= 2 or multiple emoji entries exist.
      if (maxCount >= 2 || totalEmojisAcrossPills >= 2) {
        return myEmoji;
      }
      return null;
    }

    return unique.join(' ') || null;
  }

  function renderReactionSummary() {
    const partner = state.partnerUsername || getPartnerUsername();
    if (partner) state.partnerUsername = partner;
    ui.friendReactWho.textContent = partner ? `@${partner}` : 'Friend';

    const myEmoji = state.activeEmoji || null;
    ui.myReactBox.classList.toggle('has-reaction', Boolean(myEmoji));
    ui.myReactVal.textContent = myEmoji || 'None';

    const card = resolveCurrentCard();
    const friendEmoji = state.inChatReel && card
      ? readFriendReaction(card, myEmoji)
      : state.friendReaction;
    state.friendReaction = friendEmoji;

    ui.friendReactBox.classList.toggle('has-reaction', Boolean(friendEmoji));
    ui.friendReactVal.textContent = friendEmoji || 'None';
  }

  function renderEmojiButtons(emojis, activeEmoji = state.activeEmoji) {
    const list = (Array.isArray(emojis) && emojis.length > 0) ? emojis : DEFAULT_EMOJIS;
    ui.emojiRow.textContent = '';
    ui.emojiBtns = list.map((emoji) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ig-crc-emoji-btn';
      if (activeEmoji && emoji === activeEmoji) {
        btn.classList.add('is-active');
      }
      btn.dataset.emoji = emoji;
      btn.textContent = emoji;
      btn.setAttribute('aria-label', `React with ${emoji}`);
      btn.disabled = state.actionBusy;
      btn.addEventListener('click', () => {
        void reactToCurrentReel(emoji, btn);
      });
      ui.emojiRow.append(btn);
      return btn;
    });
    renderReactionSummary();
  }

  // Initial render with defaults until live customized emojis are synced.
  renderEmojiButtons(DEFAULT_EMOJIS, null);

  function showToast(message) {
    ui.toast.textContent = message;
    ui.toast.classList.add('is-visible');
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      ui.toast.classList.remove('is-visible');
    }, 2200);
  }

  function setVeil(visible, label = 'Loading reel...') {
    ui.veilLabel.textContent = label;
    ui.veil.classList.toggle('is-visible', visible);
  }

  function clearEmojiHighlight() {
    state.activeEmoji = null;
    for (const btn of ui.emojiBtns) {
      btn.classList.remove('is-active');
    }
  }

  function setActionBusy(busy) {
    state.actionBusy = busy;
    for (const btn of ui.emojiBtns) {
      btn.disabled = busy;
    }
  }

  function renderSender() {
    const info = state.currentSender;
    if (!info) {
      ui.senderHeaderText.textContent = 'Chat Reel';
      ui.senderMain.textContent = 'Chat Reel';
      ui.senderSub.textContent = '';
      return;
    }
    ui.senderHeaderText.textContent = info.display;
    ui.senderMain.textContent = info.display;
    ui.senderSub.textContent = info.subtitle;
  }

  function clearNavCooldown() {
    state.navCooldownUntil = 0;
    if (state.navCooldownTimer) {
      clearTimeout(state.navCooldownTimer);
      state.navCooldownTimer = null;
    }
  }

  function startNavCooldown() {
    clearNavCooldown();
    state.navCooldownUntil = Date.now() + NAV_COOLDOWN_MS;
    state.navCooldownTimer = setTimeout(() => {
      state.navCooldownTimer = null;
      state.navCooldownUntil = 0;
      scheduleUpdateUI();
    }, NAV_COOLDOWN_MS);
  }

  function resetState() {
    state.inChatReel = false;
    state.modalOpened = false;
    state.commentsOpen = false;
    state.syncToken++;
    state.pendingResync = false;
    state.sessionToken++;
    clearNavCooldown();
    state.threadPath = null;
    state.currentBtn = null;
    state.currentImgKey = null;
    state.currentTop = 0;
    state.currentSender = null;
    state.activeEmoji = null;
    state.friendReaction = null;
    state.scrollContainer = null;
    clearEmojiHighlight();
    renderReactionSummary();
    ui.backdrop.classList.remove('is-visible');
    ui.panel.classList.remove('is-visible');
    ui.closeBtn.classList.remove('is-aligned');
    setVeil(false);
    setActionBusy(false);
  }

  function updatePanelGeometry() {
    const dialogOpen = Boolean(getActiveDialog());
    if (!state.inChatReel || !dialogOpen || state.switching) {
      ui.panel.classList.remove('is-visible');
      return;
    }

    const sidebar = findRightSidebar();
    if (!sidebar) {
      ui.panel.classList.remove('is-visible');
      const dialog = getActiveDialog();
      const hasVideoGroup = Boolean(dialog?.querySelector('[role="group"][aria-label="Video player"]'));
      if (state.modalOpened && hasVideoGroup && state.sidebarMissingSession !== state.sessionToken) {
        state.sidebarMissingSession = state.sessionToken;
        recordError('sidebar_missing', 'Right sidebar not found for open modal', {
          dialogs: document.querySelectorAll('[role="dialog"]').length,
          hasVideoGroup,
          vw: window.innerWidth,
          vh: window.innerHeight
        });
      }
      return;
    }

    const rect = sidebar.getBoundingClientRect();
    if (rect.width < 200 || rect.height < 180) {
      ui.panel.classList.remove('is-visible');
      return;
    }

    ui.panel.style.top = `${Math.max(0, rect.top)}px`;
    ui.panel.style.left = `${Math.max(0, rect.left)}px`;
    ui.panel.style.width = `${rect.width}px`;
    ui.panel.style.height = `${rect.height}px`;
    ui.panel.classList.toggle('is-collapsed', state.commentsOpen);
    ui.commentsToggle.textContent = state.commentsOpen ? 'Back to DM' : 'Comments';
    ui.panel.classList.add('is-visible');
  }

  function isNestedDialogOpen() {
    const dialogs = document.querySelectorAll('[role="dialog"]');
    return dialogs.length > 1 && !state.actionBusy && !state.syncingEmojis;
  }

  function alignCloseButton() {
    const nativeClose = findCloseButton();
    if (!nativeClose) {
      ui.closeBtn.classList.remove('is-aligned');
      return;
    }
    const cRect = nativeClose.getBoundingClientRect();
    if (cRect.width > 0 && cRect.height > 0) {
      ui.closeBtn.style.top = `${Math.max(0, cRect.top)}px`;
      ui.closeBtn.style.left = `${Math.max(0, cRect.left)}px`;
      ui.closeBtn.style.right = 'auto';
      ui.closeBtn.style.width = `${Math.max(32, cRect.width)}px`;
      ui.closeBtn.style.height = `${Math.max(32, cRect.height)}px`;
      ui.closeBtn.classList.add('is-aligned');
    } else {
      ui.closeBtn.classList.remove('is-aligned');
    }
  }

  function updateBackdrop() {
    // Hide the blur cutout if another nested IG popup (e.g. Share/Options) is open on top,
    // except while our background emoji reaction is temporarily opening/hiding IG's picker.
    if (!state.inChatReel || state.switching || isNestedDialogOpen()) {
      ui.backdrop.classList.remove('is-visible');
      return;
    }

    if (getActiveDialog()) {
      alignCloseButton();
    }

    const bounds = findModalBoxBounds();
    if (!bounds) {
      ui.backdrop.classList.remove('is-visible');
      return;
    }

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const l = Math.round(bounds.left);
    const t = Math.round(bounds.top);
    const r = Math.round(bounds.right);
    const b = Math.round(bounds.bottom);

    ui.backdrop.style.clipPath =
      `polygon(evenodd, 0px 0px, ${vw}px 0px, ${vw}px ${vh}px, 0px ${vh}px, 0px 0px, ` +
      `${l}px ${t}px, ${l}px ${b}px, ${r}px ${b}px, ${r}px ${t}px, ${l}px ${t}px)`;
    ui.backdrop.classList.add('is-visible');
  }

  function updateUI() {
    const dialogOpen = Boolean(getActiveDialog());
    const nestedOpen = isNestedDialogOpen();
    const visible = state.inChatReel && (dialogOpen || state.switching) && !nestedOpen;
    ui.nav.classList.toggle('is-visible', visible);

    if (visible) {
      const navBlocked = state.switching || Date.now() < state.navCooldownUntil;
      ui.prevBtn.disabled = navBlocked;
      ui.nextBtn.disabled = navBlocked;
      renderSender();
      renderReactionSummary();
    }

    updateBackdrop();
    updatePanelGeometry();
  }

  function scheduleUpdateUI() {
    if (state.rafPending) return;
    state.rafPending = true;
    requestAnimationFrame(() => {
      state.rafPending = false;
      updateUI();
    });
  }

  function findCurrentIndex(cards) {
    if (state.currentBtn && state.currentBtn.isConnected) {
      const exactIdx = cards.indexOf(state.currentBtn);
      if (exactIdx !== -1) return exactIdx;
    }

    if (state.currentImgKey) {
      const matchingIndices = [];
      cards.forEach((card, i) => {
        if (getImgKey(card) === state.currentImgKey) {
          matchingIndices.push(i);
        }
      });

      if (matchingIndices.length === 1) return matchingIndices[0];
      if (matchingIndices.length > 1) {
        return matchingIndices.reduce((bestIdx, i) => {
          const dist = Math.abs(cards[i].getBoundingClientRect().top - state.currentTop);
          const bestDist = Math.abs(cards[bestIdx].getBoundingClientRect().top - state.currentTop);
          return dist < bestDist ? i : bestIdx;
        }, matchingIndices[0]);
      }
    }

    return -1;
  }

  function resolveCurrentCard() {
    if (state.currentBtn && state.currentBtn.isConnected) {
      return state.currentBtn;
    }
    const cards = getReelCards();
    const idx = findCurrentIndex(cards);
    if (idx !== -1) {
      state.currentBtn = cards[idx];
      return cards[idx];
    }
    return null;
  }

  async function waitForDialog(shouldExist, timeoutMs = 1800) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (Boolean(getActiveDialog()) === shouldExist) return true;
      await delay(40);
    }
    return Boolean(getActiveDialog()) === shouldExist;
  }

  async function closeModal() {
    document.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape',
      code: 'Escape',
      keyCode: 27,
      which: 27,
      bubbles: true,
      cancelable: true
    }));
    if (await waitForDialog(false, 700)) return true;

    const closeBtn = findCloseButton();
    if (closeBtn) {
      closeBtn.click();
      return waitForDialog(false, 1100);
    }
    return !getActiveDialog();
  }

  function readCustomQuickEmojis(picker) {
    if (!picker) return null;

    const emojis = [];
    let activeEmoji = null;

    for (const btn of picker.querySelectorAll('div[role="button"], button')) {
      if (btn.querySelector('svg[aria-label="Choose an emoji"]')) continue;
      const emoji = (btn.textContent || '').trim();
      if (!emoji) continue;
      emojis.push(emoji);
      if (btn.getAttribute('aria-pressed') === 'true') {
        activeEmoji = emoji;
      }
    }

    return emojis.length > 0 ? { emojis, activeEmoji } : null;
  }

  async function waitForEmojiPickerState(shouldExist, timeoutMs = 900) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (Boolean(getEmojiPickerDialog()) === shouldExist) return true;
      await delay(35);
    }
    return Boolean(getEmojiPickerDialog()) === shouldExist;
  }

  async function closeEmojiPickerOnly(picker, reactBtn) {
    if (!picker) return;
    // Try non-bubbling Escape on the picker first so the Reel modal never closes.
    picker.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape',
      code: 'Escape',
      keyCode: 27,
      which: 27,
      bubbles: false,
      cancelable: true
    }));
    if (await waitForEmojiPickerState(false, 220)) return;

    if (reactBtn && reactBtn.isConnected) {
      pressElement(reactBtn);
      await waitForEmojiPickerState(false, 350);
    }
  }

  async function waitForSyncIdle(timeoutMs = 1200) {
    const start = Date.now();
    while (state.syncingEmojis && Date.now() - start < timeoutMs) {
      await delay(25);
    }
  }

  async function syncCustomEmojis() {
    if (state.switching || state.actionBusy || !state.inChatReel) return;
    if (state.syncingEmojis) {
      state.pendingResync = true;
      return;
    }

    const targetCard = resolveCurrentCard();
    if (!targetCard) return;

    const myToken = ++state.syncToken;
    state.syncingEmojis = true;
    state.pendingResync = false;
    let picker = null;
    let reactBtn = null;

    const isStale = () => (
      state.syncToken !== myToken ||
      state.switching ||
      state.actionBusy ||
      !state.inChatReel ||
      resolveCurrentCard() !== targetCard
    );

    try {
      picker = getEmojiPickerDialog();
      if (!picker) {
        reactBtn = await revealActionButtonNoScroll(targetCard, 'React to message from ');
        if (!reactBtn || isStale()) return;

        pressElement(reactBtn);
        const start = Date.now();
        while (Date.now() - start < 900) {
          if (isStale()) return;
          hideEmojiPicker();
          picker = getEmojiPickerDialog();
          if (picker) break;
          await delay(35);
        }
      }

      if (!picker || isStale()) return;

      const parsed = readCustomQuickEmojis(picker);
      if (!parsed || isStale()) return;

      // Only update shared reaction state after confirming we are still on the same reel/sync token.
      state.customEmojis = parsed.emojis;
      state.activeEmoji = parsed.activeEmoji;
      renderEmojiButtons(parsed.emojis, parsed.activeEmoji);
    } catch (err) {
      // Silent fallback to cached/default emojis — never interrupt viewing.
      recordError('sync_emojis_failed', err);
    } finally {
      if (picker) {
        await closeEmojiPickerOnly(picker, reactBtn);
      }
      clearHiddenPickers();
      state.syncingEmojis = false;
      if (state.pendingResync && state.inChatReel && !state.switching && !state.actionBusy) {
        state.pendingResync = false;
        void syncCustomEmojis();
      }
    }
  }

  function findEmojiInPicker(emoji) {
    const picker = getEmojiPickerDialog();
    if (!picker) return null;

    picker.setAttribute('data-ig-crc-bg-picker', 'true');
    const items = Array.from(picker.querySelectorAll('div[role="button"], button'));
    for (const el of items) {
      if (el.querySelector('svg[aria-label="Choose an emoji"]')) continue;
      const text = (el.textContent || '').trim();
      const label = (el.getAttribute('aria-label') || '').trim();
      if (text === emoji || label === emoji) {
        return { el, container: picker };
      }
    }

    return null;
  }

  function clearHiddenPickers() {
    for (const el of document.querySelectorAll('[data-ig-crc-bg-picker="true"]')) {
      el.removeAttribute('data-ig-crc-bg-picker');
    }
  }

  function hideEmojiPicker() {
    const picker = getEmojiPickerDialog();
    if (picker) picker.setAttribute('data-ig-crc-bg-picker', 'true');
  }

  async function revealActionButtonNoScroll(cardBtn, ariaPrefix) {
    const article = getCardArticle(cardBtn);
    if (!article) return null;

    // Hover the full-width chat row (p2) first — that's what reveals Message actions in IG.
    const rowP1 = article.parentElement;
    const rowP2 = rowP1?.parentElement;
    dispatchHover(rowP2);
    dispatchHover(rowP1);
    dispatchHover(article);
    await delay(50);

    const start = Date.now();
    while (Date.now() - start < 900) {
      const group = getMessageActionsGroup(article);
      const btn = group?.querySelector(`div[role="button"][aria-label^="${ariaPrefix}"]`);
      if (btn) return btn;
      dispatchHover(rowP2);
      dispatchHover(article);
      await delay(50);
    }

    return null;
  }

  async function reactToCurrentReel(emoji, activeBtn) {
    if (state.switching || state.actionBusy || !state.inChatReel) return;

    const prevActiveEmoji = state.activeEmoji;

    // Optimistic instant visual highlight — video keeps playing, modal stays open.
    clearEmojiHighlight();
    state.activeEmoji = emoji;
    activeBtn.classList.add('is-active');
    setActionBusy(true);
    state.syncToken++;
    state.pendingResync = false;

    let picker = null;
    let reactBtn = null;

    try {
      // Wait for any in-flight syncCustomEmojis() to finish closing its picker cleanly.
      await waitForSyncIdle();

      // Never reuse a stale/closing picker left over from the previous react/unreact.
      const stalePicker = getEmojiPickerDialog();
      if (stalePicker) {
        hideEmojiPicker();
        await closeEmojiPickerOnly(stalePicker, null);
        await waitForEmojiPickerState(false, 500);
      }

      const cardBtn = resolveCurrentCard();
      if (!cardBtn) {
        throw new Error('Reel card not found in chat');
      }

      reactBtn = await revealActionButtonNoScroll(cardBtn, 'React to message from ');
      if (!reactBtn) {
        throw new Error('React button not found');
      }

      // Full pointer press sequence opens IG's popover reliably while Reel modal stays open.
      pressElement(reactBtn);

      const start = Date.now();
      while (Date.now() - start < 1100) {
        hideEmojiPicker();
        picker = getEmojiPickerDialog();
        if (picker) break;
        await delay(35);
      }

      if (!picker) {
        throw new Error('Emoji picker did not open');
      }

      // Keep customized quick emojis synced whenever the picker opens.
      const parsed = readCustomQuickEmojis(picker);
      if (parsed) {
        state.customEmojis = parsed.emojis;
      }

      const found = findEmojiInPicker(emoji);
      if (!found) {
        await closeEmojiPickerOnly(picker, reactBtn);
        throw new Error(`Emoji ${emoji} missing in picker`);
      }

      // Check IG's authoritative aria-pressed state so toggling off clears our UI highlight cleanly.
      const wasPressed = found.el.getAttribute('aria-pressed') === 'true';
      pressElement(found.el);

      // Wait for Instagram to actually dismiss the picker and settle before allowing the next click.
      const closed = await waitForEmojiPickerState(false, 900);
      if (!closed) {
        await closeEmojiPickerOnly(picker, reactBtn);
      }
      await delay(140);

      const nextActive = wasPressed ? null : emoji;
      state.activeEmoji = nextActive;
      renderEmojiButtons(parsed ? parsed.emojis : (state.customEmojis || DEFAULT_EMOJIS), nextActive);
      // Re-scan once Instagram finishes rendering the updated DM reaction pill.
      setTimeout(scheduleUpdateUI, 450);
    } catch (err) {
      recordError('react_failed', err, {
        hasReactBtn: Boolean(reactBtn),
        hasPicker: Boolean(picker),
        emoji
      });
      state.activeEmoji = prevActiveEmoji;
      renderEmojiButtons(state.customEmojis || DEFAULT_EMOJIS, prevActiveEmoji);
      showToast(err?.message || 'Could not react');
    } finally {
      clearHiddenPickers();
      setActionBusy(false);
      scheduleUpdateUI();
    }
  }

  function stopBubble(event) {
    event.stopPropagation();
  }

  function isolateFromDocument(container) {
    for (const evtName of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'touchstart', 'touchend', 'focusin', 'focusout']) {
      container.addEventListener(evtName, stopBubble, false);
    }
  }

  async function waitForScrollviewReady(timeoutMs = 350) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const sv = document.getElementById('scrollview');
      if (!sv || sv.getAttribute('aria-hidden') !== 'true') return true;
      await delay(35);
    }
    return false;
  }

  async function openCardWithRetry(cardBtn) {
    if (!cardBtn || !cardBtn.isConnected) return { opened: false, retried: false };
    cardBtn.scrollIntoView({ block: 'center' });
    await delay(50);
    state.currentTop = cardBtn.getBoundingClientRect().top;
    cardBtn.click();
    if (await waitForDialog(true, 900)) return { opened: true, retried: false };
    if (!cardBtn.isConnected) return { opened: false, retried: false };
    pressElement(cardBtn);
    const opened = await waitForDialog(true, 2600);
    return { opened, retried: true };
  }

  async function reopenCardQuietly(cardBtn) {
    if (!cardBtn || !cardBtn.isConnected) return false;
    if (getActiveDialog()) return true;
    await waitForScrollviewReady(300);
    const { opened } = await openCardWithRetry(cardBtn);
    if (opened) {
      state.inChatReel = true;
      state.modalOpened = true;
      state.currentBtn = cardBtn;
    }
    return opened;
  }

  function isDuplicateQuotedReply(candidate, delta, prevImgKey) {
    return Boolean(
      delta > 0 &&
      prevImgKey &&
      isRepliedReelCard(candidate) &&
      getImgKey(candidate) === prevImgKey
    );
  }

  function pickNeighborAtIndex(cards, idx, delta, prevImgKey) {
    if (idx === -1) return null;
    let nextIdx = idx + delta;
    while (nextIdx >= 0 && nextIdx < cards.length) {
      const candidate = cards[nextIdx];
      // After flushing a reply, IG appends a new quoted preview of the same reel at the bottom.
      if (isDuplicateQuotedReply(candidate, delta, prevImgKey) || candidate === state.currentBtn) {
        nextIdx += delta;
        continue;
      }
      return candidate;
    }
    return null;
  }

  async function findNeighborCard(delta, prevImgKey) {
    let cards = getReelCards();
    let idx = findCurrentIndex(cards);

    const immediate = pickNeighborAtIndex(cards, idx, delta, prevImgKey);
    if (immediate) return immediate;

    const scroller = (state.scrollContainer && state.scrollContainer.isConnected)
      ? state.scrollContainer
      : findScrollContainer(cards[0] || state.currentBtn);

    if (!scroller) return null;
    state.scrollContainer = scroller;

    const seenKeys = new Set(cards.map((card) => getImgKey(card)).filter(Boolean));
    // Recompute anchorTop after any reply flush shifts the chat scroll position.
    const anchorTop = (idx !== -1 && cards[idx]?.isConnected)
      ? cards[idx].getBoundingClientRect().top
      : state.currentTop;

    for (let attempt = 0; attempt < MAX_SCROLL_ATTEMPTS; attempt++) {
      const beforeScrollTop = scroller.scrollTop;
      scroller.scrollTop += delta * SCROLL_STEP_PX;
      await delay(200);

      cards = getReelCards();
      idx = findCurrentIndex(cards);

      const neighbor = pickNeighborAtIndex(cards, idx, delta, prevImgKey);
      if (neighbor) return neighbor;

      const newlyMounted = cards.filter((card) => {
        const key = getImgKey(card);
        if (!key || key === prevImgKey || seenKeys.has(key)) return false;
        if (isDuplicateQuotedReply(card, delta, prevImgKey)) return false;
        const top = card.getBoundingClientRect().top;
        return delta < 0 ? top <= anchorTop + 40 : top >= anchorTop - 40;
      });

      if (newlyMounted.length > 0) {
        return delta < 0 ? newlyMounted[newlyMounted.length - 1] : newlyMounted[0];
      }

      if (Math.abs(scroller.scrollTop - beforeScrollTop) < 2) {
        break;
      }
    }

    return null;
  }

  function cannotScrollFurther(scroller, delta) {
    if (!scroller) return true;
    if (delta < 0) return scroller.scrollTop <= 1;
    return scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
  }

  async function navigateReel(delta) {
    if (state.switching || state.actionBusy || !state.inChatReel) return;

    const remainingMs = state.navCooldownUntil - Date.now();
    if (remainingMs > 0) {
      showToast(`Wait ${Math.ceil(remainingMs / 1000)}s`);
      return;
    }

    const prevCard = resolveCurrentCard();
    const prevImgKey = state.currentImgKey;
    const prevSender = state.currentSender;
    const prevCommentsOpen = state.commentsOpen;
    const prevTop = state.currentTop;
    const prevScrollContainer = state.scrollContainer;

    // Pre-check before closing the modal so hitting the first/last reel never closes the viewer.
    const cardsNow = getReelCards();
    const idxNow = findCurrentIndex(cardsNow);
    const immediateNow = pickNeighborAtIndex(cardsNow, idxNow, delta, prevImgKey);
    const scrollerNow = (state.scrollContainer && state.scrollContainer.isConnected)
      ? state.scrollContainer
      : findScrollContainer(cardsNow[0] || prevCard);
    if (!immediateNow && cannotScrollFurther(scrollerNow, delta)) {
      recordError('navigate_boundary', delta < 0 ? 'No older reel loaded' : 'No newer reel loaded', {
        delta,
        cards: cardsNow.length,
        idx: idxNow,
        hasScroller: Boolean(scrollerNow)
      });
      showToast(delta < 0 ? 'No older reel loaded' : 'No newer reel loaded');
      return;
    }

    const restorePreviousState = () => {
      state.currentBtn = prevCard;
      state.currentImgKey = prevImgKey;
      state.currentSender = prevSender;
      state.commentsOpen = prevCommentsOpen;
      state.currentTop = prevTop;
      state.scrollContainer = prevScrollContainer;
    };

    const recoverPreviousModal = async (toastMsg) => {
      restorePreviousState();
      if (toastMsg) showToast(toastMsg);
      const restored = await reopenCardQuietly(prevCard);
      if (!restored) {
        resetState();
        return false;
      }
      return true;
    };

    state.switching = true;
    state.syncToken++;
    state.pendingResync = false;
    setVeil(true, 'Loading reel...');
    scheduleUpdateUI();

    let openedNew = false;

    try {
      await nextFrame();

      const closed = await closeModal();
      if (!closed) {
        recordError('navigate_close_failed', 'Could not close current reel', { delta });
        showToast('Could not close current reel');
        return;
      }

      await delay(80);
      await waitForScrollviewReady(350);

      const target = await findNeighborCard(delta, prevImgKey);
      if (!target || !target.isConnected) {
        recordError('navigate_no_neighbor', 'No neighbor found after scroll', {
          delta,
          cards: getReelCards().length,
          hasPrevCard: Boolean(prevCard?.isConnected)
        });
        openedNew = await recoverPreviousModal(delta < 0 ? 'No older reel loaded' : 'No newer reel loaded');
        return;
      }

      state.currentBtn = target;
      state.currentImgKey = getImgKey(target);
      state.currentSender = detectSender(target);
      state.commentsOpen = false;
      state.scrollContainer = findScrollContainer(target);
      clearEmojiHighlight();

      const { opened: reopened, retried } = await openCardWithRetry(target);
      if (!reopened) {
        recordError('navigate_reopen_failed', 'Target reel modal did not open', {
          delta,
          retried,
          targetConnected: Boolean(target?.isConnected),
          dialogs: document.querySelectorAll('[role="dialog"]').length,
          hasVideoGroup: Boolean(document.querySelector('[role="group"][aria-label="Video player"]')),
          hasVideo: Boolean(document.querySelector('video')),
          scrollviewHidden: document.getElementById('scrollview')?.getAttribute('aria-hidden') === 'true'
        });
        openedNew = await recoverPreviousModal('Could not open reel — kept current');
      } else {
        state.modalOpened = true;
        openedNew = true;
      }
    } catch (err) {
      recordError('navigate_exception', err, { delta });
      openedNew = await recoverPreviousModal('Failed to switch reel — kept current');
    } finally {
      if (openedNew) {
        await nextFrame();
        await delay(80);
      }
      setVeil(false);
      state.switching = false;
      startNavCooldown();
      scheduleUpdateUI();
      if (openedNew) {
        void syncCustomEmojis();
      }
    }
  }

  function handleDocumentClick(event) {
    if (state.switching || state.actionBusy || !isThreadUrl()) return;
    if (event.target.closest('a') || event.target.closest('#ig-crc-panel')) return;

    const rawBtn = event.target.closest('div[role="button"]');
    if (!rawBtn) return;

    // Require the clicked button itself to be (or wrap) a Clip thumbnail, never reaction/mute/more buttons.
    const article = rawBtn.closest('div[role="article"]');
    const hasClip = Boolean(rawBtn.querySelector('svg[aria-label="Clip"]'));
    const isStandalone = Boolean(article && hasClip);
    const group = rawBtn.closest('div[role="group"]');
    const isQuotedReel = Boolean(
      !article &&
      group &&
      group.getAttribute('aria-label') !== 'Message actions' &&
      hasClip
    );

    if (!isStandalone && !isQuotedReel) return;

    // Always store the innermost clickable Clip button so nested buttons on replied reels match cleanly.
    const cardBtn = isClipThumbnailButton(rawBtn)
      ? rawBtn
      : Array.from(rawBtn.querySelectorAll('div[role="button"]')).find(isClipThumbnailButton);
    if (!cardBtn) return;

    state.inChatReel = true;
    state.modalOpened = false;
    state.commentsOpen = false;
    state.syncToken++;
    state.pendingResync = false;
    state.sessionToken++;
    state.threadPath = location.pathname;
    state.currentBtn = cardBtn;
    state.currentImgKey = getImgKey(cardBtn);
    state.currentTop = cardBtn.getBoundingClientRect().top;
    state.currentSender = detectSender(cardBtn);
    state.scrollContainer = findScrollContainer(cardBtn);
    clearEmojiHighlight();

    void (async () => {
      let opened = false;
      try {
        opened = await waitForDialog(true, 1800);
        if (opened) {
          state.modalOpened = true;
        } else if (!state.switching) {
          recordError('dialog_open_timeout', 'Clicked Clip card but modal did not open', {
            dialogs: document.querySelectorAll('[role="dialog"]').length,
            hasVideo: Boolean(document.querySelector('video')),
            cardConnected: Boolean(cardBtn?.isConnected),
            isQuoted: isRepliedReelCard(cardBtn)
          });
          resetState();
        }
      } finally {
        scheduleUpdateUI();
        if (opened) {
          await delay(100);
          void syncCustomEmojis();
        }
      }
    })();
  }

  function handleKeydown(event) {
    if (!state.inChatReel || state.switching || state.actionBusy) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.closest('input, textarea, [contenteditable="true"], [role="textbox"]')) {
      return;
    }

    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      void navigateReel(-1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      void navigateReel(1);
    }
  }

  ui.closeBtn.addEventListener('click', () => {
    if (state.switching || state.actionBusy) return;
    void (async () => {
      state.switching = true;
      state.syncToken++;
      state.pendingResync = false;
      try {
        const closed = await closeModal();
        if (closed) {
          resetState();
        } else {
          recordError('close_failed', 'Close button did not dismiss modal', {
            dialogs: document.querySelectorAll('[role="dialog"]').length,
            hasNativeClose: Boolean(findCloseButton())
          });
        }
      } catch (err) {
        recordError('close_exception', err);
      } finally {
        setVeil(false);
        state.switching = false;
        scheduleUpdateUI();
      }
    })();
  });

  // Prevent interactions inside our overlay panel/nav from bubbling to IG's outside-click modal dismiss.
  isolateFromDocument(ui.panel);
  isolateFromDocument(ui.nav);

  // Absorb clicks/pointer events on the blurred outer area so IG doesn't close the reel.
  for (const evtName of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    ui.backdrop.addEventListener(evtName, (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
  }

  ui.prevBtn.addEventListener('click', () => {
    void navigateReel(-1);
  });

  ui.nextBtn.addEventListener('click', () => {
    void navigateReel(1);
  });

  ui.commentsToggle.addEventListener('click', () => {
    state.commentsOpen = !state.commentsOpen;
    scheduleUpdateUI();
  });

  window.addEventListener('resize', scheduleUpdateUI);
  document.addEventListener('click', handleDocumentClick, true);
  document.addEventListener('keydown', handleKeydown);

  const observer = new MutationObserver(() => {
    if (state.switching || state.actionBusy) return;

    const dialogOpen = Boolean(getActiveDialog());
    if (state.inChatReel && dialogOpen) {
      state.modalOpened = true;
    } else if (state.inChatReel && !dialogOpen) {
      if (state.modalOpened || (!isThreadUrl() && !isPostUrl())) {
        resetState();
      }
    }

    scheduleUpdateUI();
  });

  observer.observe(document.body, { childList: true, subtree: true });
})();
