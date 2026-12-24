// 중계만 한다. 피클이 연 탭(과 그 탭이 연 탭)에만 chrome.debugger 로 붙는다. 어떤 CDP 를 보낼지는 PC 프로그램이 거른다.
/* global chrome */
import { holdPopups, isHomeShaped } from './popupHold.js';

const HOST = 'com.pickle.pc';
const GROUP = '피클';

let port = null;
/** 피클이 연 탭. service worker 가 다시 떠도 남는다. */
const mine = new Set();
const ready = chrome.storage.session.get('tabs').then(({ tabs }) => (tabs ?? []).forEach((t) => mine.add(t)));
const remember = () => chrome.storage.session.set({ tabs: [...mine] });
/** 빌린 내 탭(명세 08 §6): 사용자가 연 탭에 일하는 동안만 붙는다. 옮기거나 묶거나 그 화면에 무엇도 넣지 않는다. */
const borrowed = new Set();
/** 사용자가 「지금 멈추기」·「취소」로 뗀 일. 그 일에서는 다시 붙지 않는다. */
const left = new Set();
let task;
const userReady = Promise.all([chrome.storage.session.get(['borrowed', 'left', 'task']), chrome.storage.local.get(['userTabs', 'profile'])]).then(async ([session, local]) => {
  (session.borrowed ?? []).forEach((t) => borrowed.add(t));
  (session.left ?? []).forEach((t) => left.add(t));
  task = session.task;
  userTabs = local.userTabs !== false;
  profile = local.profile ?? crypto.randomUUID();
  if (!local.profile) await chrome.storage.local.set({ profile });
});
/** 「내 탭 다루기」. 이 크롬에서만 켜고 끈다. */
let userTabs = true;
let profile;
let acting = false;
/** PC 프로그램이 다른 프로필의 확장과 일하고 있다. */
let refused = false;
const rememberBorrowed = () => chrome.storage.session.set({ borrowed: [...borrowed], left: [...left], task });
/** 피클 탭을 여는 창. 사용자의 창에 열면 뒤에 가려져 입력과 화면 찍기가 멈춘다. */
let ownWindow;
const windowReady = chrome.storage.session.get('window').then((s) => (ownWindow = s.window));
const post = (message) => port?.postMessage(message);
/** PC 프로그램이 알려 준 상태. 받기 전에는 PC 프로그램에 닿지 않은 것이다(host 만 떠서 기다릴 수 있다). */
let status = null;

/** 떼기가 올 때마다 는다. 붙는 사이에 온 떼기를 안다. */
let releases = 0;

/** `still` 은 빌릴 때만 준다. 붙는 사이에 거짓이 되면 도로 뗀다. */
async function attach(tabId, openerTabId, still) {
  await chrome.debugger.attach({ tabId }, '1.3').catch((e) => {
    if (!/already attached/i.test(e.message)) throw e;
  });
  const { targetInfo } = await chrome.debugger.sendCommand({ tabId }, 'Target.getTargetInfo');
  if (still && !still()) {
    await chrome.debugger.detach({ tabId }).catch(() => {});
    throw new Error('PC 에서 멈췄어요');
  }
  post({ type: 'tab', tabId, openerTabId, targetInfo, ...(borrowed.has(tabId) ? { borrowed: true } : {}) });
}

/** 빌린 탭을 모두 뗀다. 사용자가 뗀 것이면 그 일에서는 다시 붙지 않는다. */
async function release(reason) {
  releases++;
  if (!borrowed.size) return;
  const tabs = [...borrowed];
  borrowed.clear();
  if (reason === 'canceled_by_user' && task !== undefined) left.add(task);
  await rememberBorrowed();
  for (const tabId of tabs) {
    await chrome.debugger.detach({ tabId }).catch(() => {});
    post({ type: 'detached', tabId, reason: reason ?? 'released' });
  }
  showPopup();
}

/** 다른 확장의 프레임 때문에 크롬이 디버거를 떼거나 거절한 피클 탭. 이 탭에서만 이동할 때도 뗀다. */
const intruded = new Set();
/** 다른 확장이 꽂은 프레임을 떼는 스크립트. 사용자의 다른 탭에는 넣지 않는다. */
function strip(target) {
  intruded.add(target.tabId);
  return chrome.scripting.executeScript({ target, files: ['strip.js'], injectImmediately: true }).catch(() => {});
}

async function group(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const [existing] = await chrome.tabGroups.query({ title: GROUP, windowId: tab.windowId });
  // 새 묶음에 창을 적지 않으면 지금 창으로 탭이 옮겨 간다.
  const groupId = await chrome.tabs.group({ tabIds: tabId, ...(existing ? { groupId: existing.id } : { createProperties: { windowId: tab.windowId } }) });
  if (!existing) await chrome.tabGroups.update(groupId, { title: GROUP });
}

async function adopt(tabId, openerTabId) {
  mine.add(tabId);
  await remember();
  // 팝업 창의 탭은 묶을 수 없다.
  await group(tabId).catch(() => {});
  await attach(tabId, openerTabId).catch(async () => {
    // 이미 꽂혀 있는 프레임이 있으면 붙지 못한다.
    await strip({ tabId, allFrames: true });
    await attach(tabId, openerTabId);
  });
}

const owned = (tabId) => {
  if (!mine.has(tabId) && !borrowed.has(tabId)) throw new Error('피클 탭이 아니다');
  return { tabId };
};

/** 화면이 그려져야 끝나는 명령(Playwright 의 누르기 전 안정 확인 포함). */
const NEEDS_SCREEN = /^(Input\.|Page\.captureScreenshot|Runtime\.callFunctionOn|DOM\.scrollIntoViewIfNeeded)/;

/** 사용자가 쓰던 크롬 창의 포커스를 지킨다. 윈도우는 창을 되살리거나 열 때 앞으로 가져올 수 있다. */
async function keepingFocus(change) {
  const focused = (await chrome.windows.getAll()).find((w) => w.focused);
  const result = await change();
  if (focused) await chrome.windows.update(focused.id, { focused: true }).catch(() => {});
  return result;
}

/** 최소화한 피클 창은 되살리고 가려진 탭은 올린다. 사용자의 창으로 옮겨 간 탭은 건드리지 않는다. */
async function surface(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const window = await chrome.windows.get(tab.windowId);
  if (window.id !== ownWindow && window.type !== 'popup') return;
  if (window.state === 'minimized') await keepingFocus(() => chrome.windows.update(window.id, { state: 'normal', focused: false }));
  if (!tab.active) await chrome.tabs.update(tabId, { active: true });
}

/** PC 프로그램이 문서 요청을 멈춰 보면 켠다. 피클 탭의 화면이 있던 호스트들. */
let holding = false;
/** 새 창의 첫 요청을 집 안 꼴만이 아니라 모두 막는다. */
let holdingAll = false;
const initiators = new Set();

/** 피클 탭의 화면(프레임 포함)이 새 창을 열 수 있는 호스트를 규칙에 더한다. */
async function watchInitiator(url) {
  if (!holding || !/^https?:/.test(url)) return;
  const host = new URL(url).hostname;
  if (host.startsWith('[')) return;
  initiators.add(host);
  await holdPopups([...initiators], holdingAll).catch((e) => post({ type: 'log', text: `popup rules: ${e.message}` }));
}

const ops = {
  /** 중계가 열렸다. 앞서 쓰던 탭에 다시 붙고, 문서 요청을 멈춰 보면 새 창도 막아 둔다. */
  async resume({ hold }) {
    holding = hold;
    for (const tabId of mine) {
      for (const frame of (await chrome.webNavigation.getAllFrames({ tabId }).catch(() => [])) ?? []) await watchInitiator(frame.url);
      await attach(tabId).catch(() => {});
    }
    return {};
  },
  async holdAll({ value }) {
    holdingAll = value;
    await holdPopups([...initiators], holdingAll);
    return {};
  },
  async status({ value }) {
    void reloadIfOutdated(value.version);
    status = value;
    showPopup();
    return {};
  },
  /** 다른 프로필의 확장이 먼저 붙어 있다. 이 연결은 그대로 두고 쓰지 않는다. */
  async refused() {
    refused = true;
    showPopup();
    return {};
  },
  async borrow({ tabId, task: by }) {
    await userReady;
    const at = releases;
    if (!userTabs) throw new Error('내 탭 다루기가 꺼져 있어요');
    if (left.has(by)) throw new Error('PC 에서 멈췄어요');
    if (mine.has(tabId)) throw new Error('피클 탭이다');
    const tab = await chrome.tabs.get(tabId);
    if (tab.incognito || !/^https?:/.test(tab.url ?? '')) throw new Error('다룰 수 없는 화면이에요');
    task = by;
    if (borrowed.has(tabId)) return {};
    borrowed.add(tabId);
    await rememberBorrowed();
    try {
      await attach(tabId, undefined, () => userTabs && at === releases && borrowed.has(tabId));
    } catch (e) {
      borrowed.delete(tabId);
      await rememberBorrowed();
      throw e;
    }
    showPopup();
    return {};
  },
  async release() {
    await release();
    return {};
  },
  /** 내 탭 목록. 붙지 않는다. 시크릿 창은 확장이 보지 못한다(`incognito`). */
  async listTabs() {
    await userReady;
    if (!userTabs) throw new Error('내 탭 다루기가 꺼져 있어요');
    const tabs = (await chrome.tabs.query({})).map((t) => ({
      tabId: t.id,
      windowId: t.windowId,
      index: t.index,
      active: t.active,
      discarded: !!t.discarded,
      pickle: mine.has(t.id),
      title: t.title ?? '',
      url: t.url || t.pendingUrl || '',
    }));
    return { tabs };
  },
  /** 사용자가 보여 달라고 했다. 여기서는 창을 앞으로 가져온다. */
  async showTab({ tabId }) {
    await userReady;
    if (!userTabs) throw new Error('내 탭 다루기가 꺼져 있어요');
    const { windowId } = await chrome.tabs.update(tabId, { active: true });
    const window = await chrome.windows.get(windowId);
    await chrome.windows.update(windowId, { focused: true, ...(window.state === 'minimized' ? { state: 'normal' } : {}) });
    return {};
  },
  /** 판정에 쓰는 탭 하나의 지금 사실. 닫혔으면 null. */
  async tabInfo({ tabId }) {
    await userReady;
    if (!userTabs) throw new Error('내 탭 다루기가 꺼져 있어요');
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t || t.incognito) return { tab: null };
    const frames = ((await chrome.webNavigation.getAllFrames({ tabId }).catch(() => [])) ?? []).filter((f) => f.frameId !== 0).map((f) => f.url);
    return { tab: { title: t.title ?? '', url: t.url || t.pendingUrl || '', frames, pickle: mine.has(tabId), discarded: !!t.discarded } };
  },
  /**
   * 누르기·찍기 전, 잠든 탭을 다시 불러오기 전에 가려진 탭을 그 창 안에서 올린다.
   * 사용자가 쓰는 창에서는 올리지 않고(치던 글이 다른 탭에 들어가지 않게), 창을 앞으로 가져오지 않는다.
   */
  async surfaceTab({ tabId }) {
    const tab = await chrome.tabs.get(tabId);
    const window = await chrome.windows.get(tab.windowId);
    if (tab.active && window.state !== 'minimized') return { raised: false };
    if (!tab.active && window.focused) throw new Error('그 창을 쓰는 중이라 하지 못했어요');
    if (window.state === 'minimized') await keepingFocus(() => chrome.windows.update(window.id, { state: 'normal', focused: false }));
    if (!tab.active) await chrome.tabs.update(tabId, { active: true });
    return { raised: !tab.active };
  },
  /** 내 탭에서 도구가 도는 중이다. 그동안 그 탭이 연 탭만 따라간다. */
  async acting({ value }) {
    acting = value;
    return {};
  },
  async closeTabs({ tabIds }) {
    await userReady;
    if (!userTabs) throw new Error('내 탭 다루기가 꺼져 있어요');
    const closed = [];
    for (const tabId of tabIds) await chrome.tabs.remove(tabId).then(() => closed.push(tabId), () => {});
    return { closed };
  },
  async createTab() {
    await windowReady;
    const open = ownWindow !== undefined && (await chrome.windows.get(ownWindow).catch(() => null));
    let tab;
    if (open) tab = await chrome.tabs.create({ windowId: ownWindow, url: 'about:blank', active: true });
    else {
      const window = await keepingFocus(() => chrome.windows.create({ url: 'about:blank', focused: false }));
      ownWindow = window.id;
      await chrome.storage.session.set({ window: ownWindow });
      tab = window.tabs[0];
    }
    await adopt(tab.id);
    return { tabId: tab.id };
  },
  async closeTab({ tabId }) {
    // 빌린 탭은 중계의 말로 닫지 않는다.
    if (!mine.has(tabId)) throw new Error('피클 탭이 아니다');
    await chrome.tabs.remove(tabId);
    return {};
  },
  /** 「직접 하기」: 여기서만 피클 창이 포커스를 가져온다. */
  async raise() {
    await windowReady;
    if (ownWindow === undefined) return {};
    const window = await chrome.windows.get(ownWindow);
    await chrome.windows.update(ownWindow, { focused: true, ...(window.state === 'minimized' ? { state: 'normal' } : {}) });
    return {};
  },
  async send({ tabId, sessionId, method, params }) {
    const target = { ...owned(tabId), ...(sessionId ? { sessionId } : {}) };
    // 빌린 탭은 창을 되살리거나 올리지 않는다.
    if (mine.has(tabId) && NEEDS_SCREEN.test(method)) await surface(tabId);
    return (await chrome.debugger.sendCommand(target, method, params)) ?? {};
  },
  // 「피클 지우기」.
  async uninstall() {
    await chrome.management.uninstallSelf();
    return {};
  },
};

/** 설치가 확장 폴더를 새 판으로 바꿨는데 크롬이 옛 판을 돌리고 있으면 다시 불러온다. 같은 판에는 한 번만 한다. */
async function reloadIfOutdated(version) {
  if (!version || version === chrome.runtime.getManifest().version) return;
  const { reloadedFor } = await chrome.storage.local.get('reloadedFor');
  if (reloadedFor === version) return;
  await chrome.storage.local.set({ reloadedFor: version });
  chrome.runtime.reload();
}

/** 1MB 를 넘는 메시지는 나뉘어 온다. */
let parts = '';

async function receive(message) {
  if (message.part !== undefined) {
    parts += message.part;
    if (!message.last) return;
    message = JSON.parse(parts);
    parts = '';
  }
  const { id, op, ...args } = message;
  try {
    post({ id, result: await ops[op](args) });
  } catch (e) {
    post({ id, error: e.message });
  }
}

async function connect() {
  await Promise.all([ready, userReady]);
  // 앞 연결(확장이 다시 뜨기 전 포함)에서 빌린 것은 잇지 않는다.
  if (!port) await release();
  if (port) return;
  const started = Date.now();
  port = chrome.runtime.connectNative(HOST);
  port.onMessage.addListener(receive);
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    port = null;
    parts = '';
    status = null;
    refused = false;
    acting = false;
    void release();
    // 붙어 있던 host 가 끝났으면 바로 새 host 를 띄워 PC 프로그램을 기다리게 한다. 바로 끝나면(등록 없음) 알람에 맡긴다.
    if (Date.now() - started > 2000) void connect();
    holding = false;
    holdingAll = false;
    initiators.clear();
    void holdPopups([]);
    // PC 프로그램이 없으면 붙어 있지 않는다.
    for (const tabId of mine) chrome.debugger.detach({ tabId }).catch(() => {});
    chrome.alarms.create('reconnect', { periodInMinutes: 0.5 });
  });
  chrome.alarms.clear('reconnect');
  post({ type: 'hello', version: chrome.runtime.getManifest().version, userAgent: navigator.userAgent, profile, userTabs });
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (mine.has(source.tabId) || borrowed.has(source.tabId)) post({ type: 'event', tabId: source.tabId, sessionId: source.sessionId, method, params });
});

// 다른 확장의 프레임이 뜨면 크롬이 target_closed 로 떼어 낸다. 탭이 남아 있으면 그 프레임을 떼고 다시 붙는다.
chrome.debugger.onDetach.addListener(async ({ tabId }, reason) => {
  // 빌린 탭은 다시 붙지 않고, 다른 확장의 프레임을 떼지도 않는다.
  if (borrowed.has(tabId)) {
    // 「취소」는 다른 빌린 탭도 함께 뗀다.
    if (reason === 'canceled_by_user') return release(reason);
    borrowed.delete(tabId);
    await rememberBorrowed();
    showPopup();
    // 탭은 남았는데 크롬이 떼어 냈으면 다른 확장의 프레임 때문이다.
    const other = reason === 'target_closed' && (await chrome.tabs.get(tabId).then(() => true, () => false));
    return post({ type: 'detached', tabId, reason: other ? 'other_extension' : reason });
  }
  if (!mine.has(tabId)) return;
  // 사용자가 알림 띠에서 「취소」했다. 다시 붙지 않는다.
  if (reason === 'canceled_by_user') {
    mine.delete(tabId);
    await remember();
  }
  if (reason !== 'target_closed') return post({ type: 'detached', tabId, reason });
  post({ type: 'reattaching', tabId });
  try {
    await strip({ tabId, allFrames: true });
    await chrome.debugger.attach({ tabId }, '1.3');
    // 붙기는 되고 명령이 모두 거절될 수 있다.
    await chrome.debugger.sendCommand({ tabId }, 'Page.getFrameTree');
    post({ type: 'reattached', tabId });
  } catch {
    // 탭이 닫히는 중이거나 프레임을 떼지 못했다.
    post({ type: 'detached', tabId, reason });
  }
});

chrome.webNavigation.onCommitted.addListener(async ({ tabId, frameId, url }) => {
  await ready;
  if (!mine.has(tabId)) return;
  await watchInitiator(url);
  if (intruded.has(tabId)) await strip({ tabId, frameIds: [frameId] });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (borrowed.delete(tabId)) {
    void rememberBorrowed();
    showPopup();
    return post({ type: 'detached', tabId, reason: 'target_closed' });
  }
  intruded.delete(tabId);
  if (!mine.delete(tabId)) return;
  void remember();
  post({ type: 'detached', tabId, reason: 'target_closed' });
});

// tabs.onCreated 의 openerTabId 는 사용자가 직접 연 새 탭에도 붙을 수 있다. 링크·window.open 으로 열린 것만 따라간다.
chrome.webNavigation.onCreatedNavigationTarget.addListener(async ({ sourceTabId, tabId, url }) => {
  await ready;
  // 내 탭이 도구가 도는 동안 연 탭은 내 탭으로 친다. 옮기거나 묶지 않는다.
  if (borrowed.has(sourceTabId)) {
    if (!acting) return;
    borrowed.add(tabId);
    await rememberBorrowed();
    await attach(tabId, sourceTabId, () => borrowed.has(tabId)).then(showPopup, (e) => {
      borrowed.delete(tabId);
      post({ type: 'log', text: `popup: ${e.message}` });
    });
    return;
  }
  if (!mine.has(sourceTabId)) return;
  try {
    await adopt(tabId, sourceTabId);
    if (holding && (holdingAll ? /^https?:/i.test(url) : isHomeShaped(url))) post({ type: 'popupHeld', tabId, url });
  } catch (e) {
    post({ type: 'log', text: `popup: ${e.message}` });
  }
});

/** 팝업이 보이는 것: PC 프로그램의 상태와 이 크롬의 것(붙어 있는 내 탭, 스위치). */
async function popupState() {
  const tabs = await Promise.all([...borrowed].map((t) => chrome.tabs.get(t).catch(() => null)));
  return { status, refused, userTabs, borrowed: tabs.filter(Boolean).map((t) => t.title || t.url) };
}

/** 열린 팝업이 없으면 받는 쪽이 없다. */
const showPopup = () => void popupState().then((view) => chrome.runtime.sendMessage({ view })).catch(() => {});

/** 확장 팝업. */
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  void (async () => {
    await userReady;
    if (typeof message.userTabs === 'boolean') {
      userTabs = message.userTabs;
      await chrome.storage.local.set({ userTabs });
      if (!userTabs) await release();
      post({ type: 'command', command: 'userTabs', value: userTabs });
    }
    if (message.command === 'stop') await release('canceled_by_user');
    // 화면 다루기는 도구 모음의 팝업에서만 바꾼다. 탭으로 연 팝업 문서는 자동 조작이 닿을 수 있다.
    const screenCommand = String(message.command).startsWith('screen');
    if (message.command && !(screenCommand && sender.tab)) post({ type: 'command', command: message.command, level: message.level, value: message.value });
    reply(await popupState());
  })();
  return true;
});

chrome.alarms.onAlarm.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
void connect();
