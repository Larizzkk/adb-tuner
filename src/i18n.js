import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stateDir } from './state.js';

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');

export const LANGUAGES = { en: 'English', ru: 'Русский' };

const EN = {
  'app.description': 'Tune hidden Android settings and disable preinstalled bloatware over ADB.',

  'tab.features': 'Features',
  'tab.debloat': 'Debloat',
  'tab.root': 'Root',
  'tab.checkpoints': 'Checkpoints',
  'tab.device': 'Device',

  'unit.rules': 'rules',
  'unit.saved': 'saved',
  'unit.rows': 'rows',

  'col.feature': 'FEATURE',
  'col.risk': 'RISK',
  'col.target': 'TARGET',
  'col.state': 'STATE',
  'col.field': 'FIELD',
  'col.value': 'VALUE',
  'col.time': 'TIME',
  'col.kind': 'KIND',
  'col.label': 'LABEL',
  'kind.checkpoint': 'checkpoint',
  'kind.apply': 'apply',

  'filter': 'filter:',
  'staged.on': 'staged on',
  'staged.off': 'staged off',
  'scroll': '{from}-{to} of {total}',
  'count': '{count} {unit}',

  'msg.initial': 'space stages a change; a applies it with a snapshot',
  'msg.tab.checkpoints': 'enter restores the selected point; n saves the current state',
  'msg.tab.root': 'root-only rules; press p to request su if the phone has it',
  'msg.tab.default': 'space stages a change; a applies it with a snapshot',
  'msg.staged': '{id}: staged {state} (press a to apply)',
  'msg.noChange': '{id}: no change',
  'msg.needsRoot': '{id} needs root. Press p to request su, or start adbd as root.',
  'msg.notInstalled': '{id}: {package} is not installed on this device',
  'msg.unreadable': '{id}: {detail}',
  'msg.unreadableFallback': 'could not read current state',
  'msg.noBaseline': '{id}: no baseline recorded yet. Press c to save a checkpoint, then turn it off.',
  'msg.nothingStaged': 'nothing staged',
  'msg.applied': '{ok} change(s) applied',
  'msg.applyFailed': '{ok} applied, {failed} failed - {first}',
  'apply.verified': 'verified on device: {verified}/{total}',
  'msg.applying': 'applying {index}/{total}: {id}',
  'msg.savingCheckpoint': 'saving checkpoint...',
  'checkpoint.uiLabel': 'ui checkpoint',
  'checkpoint.applyLabel': 'ui: {count} change(s)',
  'msg.checkpointProgress': 'checkpoint {index}/{total}',
  'msg.checkpointSaved': 'checkpoint saved: {values} values',
  'msg.restoring': 'restoring {index}/{total}: {label}',
  'msg.restored': '{values} values restored',
  'msg.restoreFailed': '{ok} values restored, {failed} failed - {first}',
  'msg.requestingRoot': 'requesting root (check the phone screen)...',
  'msg.rootAvailable': 'root available: {detail}',
  'msg.noRoot': 'no root: {detail}',
  'msg.showUnsupported': 'showing rules that do not fit this device',
  'msg.hideUnsupported': 'hiding unsupported rules',
  'msg.cancelled': 'cancelled',
  'msg.scanning': 'scanning device state...',
  'msg.verified': 'device check: {on} on, {off} off, {unreadable} unreadable',
  'msg.verifiedMissing': 'device check: {on} on, {off} off, {missing} not installed, {unreadable} unreadable',
  'msg.lang': 'language: {language}',
  'device.capabilities': 'capabilities ({count})',

  'status.applied': 'applied',
  'status.pending': 'pending',
  'status.not-installed': 'not installed',
  'status.needs-root': 'needs root',
  'status.unsupported': 'unsupported',
  'status.unavailable': 'unreadable',
  'status.denied': 'denied',
  'status.skipped': 'skipped',
  'status.failed': 'failed',

  'risk.low': 'low',
  'risk.medium': 'medium',
  'risk.high': 'high',

  'modal.applyTitle': 'Apply {count} change(s) to {device}?',
  'modal.applyBody': 'A snapshot is written first, so this can be undone.',
  'modal.applyHint': 'y apply   n cancel',
  'modal.restoreTitle': 'Restore {kind} {id}?',
  'modal.restoreBody': '{values} recorded values will be written back.',
  'modal.restoreHint': 'y restore   n cancel',
  'modal.infoHint': 'esc close',
  'info.target': 'Target',
  'info.value': 'Desired value',
  'info.current': 'On device',
  'info.risk': 'Risk',
  'info.group': 'Group',
  'info.type': 'Type',
  'info.why': 'What it does',
  'info.state': 'State',

  'footer.toggle': 'toggle',
  'footer.apply': 'apply',
  'footer.checkpoint': 'checkpoint',
  'footer.filter': 'filter',
  'footer.tabs': 'tabs',
  'footer.quit': 'quit',
  'footer.click': 'click',
  'footer.clickTwice': 'click x2',
  'footer.clickWheel': 'click/wheel',
  'footer.restore': 'restore',
  'footer.new': 'new',
  'footer.refresh': 'refresh',
  'footer.root': 'root',
  'footer.rescan': 'rescan',
  'footer.info': 'info',
  'footer.verify': 'verify',
  'footer.lang': 'lang',
  'footer.fits': 'show all',

  'lang.header': 'Language',
  'lang.current': 'current: {language}',
  'lang.available': 'available: en (English), ru (Русский)',
  'lang.unknown': 'Unknown language "{value}". Use en or ru.',
  'lang.saved': 'language set to {language}',

  'cmd.setup': 'Locate adb, or download official platform-tools into .adbtune/tools',
  'cmd.devices': 'List attached devices and their state',
  'cmd.scan': 'Read model, Android version, SDK and ROM from the device',
  'cmd.list': 'Show rules and whether they apply to this device',
  'cmd.status': 'Compare every applicable rule with the current device state',
  'cmd.fastfetch': 'Show a fetch-style device summary next to the phone brand logo',
  'cmd.verify': 'Verify on the device that each rule is really on or off',
  'cmd.info': 'Explain one rule: target, desired value, current state and rationale',
  'cmd.apply': 'Apply a profile (safe, tune, debloat, everything)',
  'cmd.profiles': 'List bundled profiles',
  'cmd.snapshots': 'List local snapshots',
  'cmd.rollback': 'Restore the values recorded in a snapshot (default: latest)',
  'cmd.ui': 'Open the full-screen visual interface',
  'cmd.checkpoint': 'Record the current state of every applicable rule',
  'cmd.lang': 'Show or set the interface language (en, ru)',
  'cmd.shell': 'Run a raw shell command on the device',
  'cmd.install': 'Install an APK with adb install',
  'cmd.uninstall': 'Uninstall a package with adb uninstall',
  'cmd.push': 'Copy a file from the computer to the device',
  'cmd.pull': 'Copy a file from the device to the computer',
  'cmd.screenshot': 'Save a PNG screenshot taken with screencap',
  'cmd.logcat': 'Print the recent device log (logcat -d)',
  'cmd.keyevent': 'Send an input key event, for example KEYCODE_HOME',
  'cmd.reboot': 'Reboot the device, optionally into recovery or the bootloader',
  'cmd.tcpip': 'Restart adbd in TCP mode on the given port',
  'cmd.usb': 'Restart adbd in USB mode',
  'cmd.connect': 'Connect to a device over TCP, host:port',
  'cmd.disconnect': 'Drop a TCP connection',
  'cmd.adb': 'Forward any other adb command unchanged, e.g. adbtune adb shell getprop',

  'fetch.os': 'OS',
  'fetch.device': 'Device',
  'fetch.brand': 'Brand',
  'fetch.rom': 'ROM',
  'fetch.root': 'Root',
  'fetch.shell': 'Shell',
  'fetch.battery': 'Battery',
  'fetch.serial': 'Serial',
  'fetch.rootAdb': 'adb root',
  'fetch.rootSu': 'su available',
  'fetch.rootNone': 'no',

  'verify.header': 'Verify on device',
  'verify.col.rule': 'Rule',
  'verify.col.expected': 'Expected',
  'verify.col.device': 'On device',
  'verify.col.result': 'Result',
  'verify.on': 'on',
  'verify.off': 'off',
  'verify.match': 'match',
  'verify.mismatch': 'off',
  'verify.missing': 'not installed',
  'verify.unreadable': 'unreadable',
  'verify.summary': '{match} match, {mismatch} not applied, {missing} not installed, {unreadable} unreadable',
  'verify.strict': 'Strict check failed: {count} rule(s) are not in the requested state.',
  'verify.allGood': 'Every applicable rule matches the requested state.',

  'info.header': 'Rule {id}',
  'info.notFound': 'Unknown rule "{id}". Run `adbtune list` to see the available ids.',
  'info.device': 'Device: {device}',
  'type.setting': 'settings key',
  'type.package': 'preinstalled app',
  'type.command': 'shell command',

  'group.performance': 'performance',
  'group.display': 'display',
  'group.developer-overlay': 'developer overlay',
  'group.input': 'input',
  'group.sound': 'sound',
  'group.notifications': 'notifications',
  'group.root': 'root',
  'group.social': 'social',
  'group.google-apps': 'Google apps',
  'group.assistant': 'assistant',
  'group.oem-apps': 'OEM apps',
  'group.telemetry': 'telemetry',
  'group.oem-store': 'OEM store',
  'group.custom-rom': 'custom ROM',

  'adb.unknownDevice': 'No target device. Attach one or pass --serial.',
  'adb.rebootScheduled': 'Reboot requested ({mode}). The device will drop off adb for a while.',
  'adb.rebootConfirm': 'Reboot {device} now? [y/N] ',
  'adb.installDone': 'Installed {path}.',
  'adb.uninstallDone': 'Uninstalled {package}.',
  'adb.uninstallConfirm': 'Uninstall {package} from the device? [y/N] ',
  'adb.pushed': '{local} -> {remote}',
  'adb.pulled': '{remote} -> {local}',
  'adb.screenshotDone': 'Screenshot saved to {file} ({size} KB).',
  'adb.screenshotEmpty': 'screencap returned no PNG data.',
  'adb.logEmpty': 'logcat is empty.',
  'adb.keySent': 'Sent {key}.',
  'adb.tcpip': 'adbd restarted on TCP port {port}. Reconnect with `adbtune connect <ip>:{port}`.',
  'adb.usb': 'adbd restarted in USB mode.',
  'adb.connected': '{target}',
  'adb.disconnected': '{target}',
};

const RU = {
  'app.description': 'Настройка скрытых параметров Android и отключение предустановленного мусора через ADB.',

  'tab.features': 'Функции',
  'tab.debloat': 'Деблит',
  'tab.root': 'Root',
  'tab.checkpoints': 'Точки',
  'tab.device': 'Устройство',

  'unit.rules': 'правил',
  'unit.saved': 'точек',
  'unit.rows': 'строк',

  'col.feature': 'ФУНКЦИЯ',
  'col.risk': 'РИСК',
  'col.target': 'ЦЕЛЬ',
  'col.state': 'СОСТОЯНИЕ',
  'col.field': 'ПАРАМЕТР',
  'col.value': 'ЗНАЧЕНИЕ',
  'col.time': 'ВРЕМЯ',
  'col.kind': 'ТИП',
  'col.label': 'НАЗВАНИЕ',
  'kind.checkpoint': 'точка',
  'kind.apply': 'снимок',

  'filter': 'фильтр:',
  'staged.on': 'ждёт вкл',
  'staged.off': 'ждёт выкл',
  'scroll': '{from}-{to} из {total}',
  'count': '{unit}: {count}',

  'msg.initial': 'space ставит изменение в очередь; a применяет его со снимком',
  'msg.tab.checkpoints': 'enter восстанавливает точку; n сохраняет текущее состояние',
  'msg.tab.root': 'правила только для root; нажмите p, чтобы запросить su',
  'msg.tab.default': 'space ставит изменение в очередь; a применяет его со снимком',
  'msg.staged': '{id}: в очереди {state} (нажмите a, чтобы применить)',
  'msg.noChange': '{id}: без изменений',
  'msg.needsRoot': '{id} требует root. Нажмите p, чтобы запросить su, или запустите adbd от root.',
  'msg.notInstalled': '{id}: {package} не установлен на этом устройстве',
  'msg.unreadable': '{id}: {detail}',
  'msg.unreadableFallback': 'не удалось прочитать текущее состояние',
  'msg.noBaseline': '{id}: нет сохранённого исходного значения. Нажмите c, чтобы сделать точку, затем выключайте.',
  'msg.nothingStaged': 'ничего не выбрано',
  'msg.applied': 'применено изменений: {ok}',
  'msg.applyFailed': 'применено {ok}, ошибок {failed} - {first}',
  'apply.verified': 'проверено на устройстве: {verified}/{total}',
  'msg.applying': 'применяю {index}/{total}: {id}',
  'msg.savingCheckpoint': 'сохраняю точку...',
  'checkpoint.uiLabel': 'точка ui',
  'checkpoint.applyLabel': 'ui: изменений {count}',
  'msg.checkpointProgress': 'точка {index}/{total}',
  'msg.checkpointSaved': 'точка сохранена: значений {values}',
  'msg.restoring': 'восстановление {index}/{total}: {label}',
  'msg.restored': 'восстановлено значений: {values}',
  'msg.restoreFailed': 'восстановлено {ok}, ошибок {failed} - {first}',
  'msg.requestingRoot': 'запрашиваю root (посмотрите на экран телефона)...',
  'msg.rootAvailable': 'root доступен: {detail}',
  'msg.noRoot': 'root нет: {detail}',
  'msg.showUnsupported': 'показаны правила, не подходящие устройству',
  'msg.hideUnsupported': 'неподходящие правила скрыты',
  'msg.cancelled': 'отменено',
  'msg.scanning': 'читаю состояние устройства...',
  'msg.verified': 'проверка устройства: включено {on}, выключено {off}, недоступно {unreadable}',
  'msg.verifiedMissing': 'проверка устройства: включено {on}, выключено {off}, не установлено {missing}, недоступно {unreadable}',
  'msg.lang': 'язык: {language}',
  'device.capabilities': 'возможности ({count})',

  'status.applied': 'включено',
  'status.pending': 'выключено',
  'status.not-installed': 'не установлен',
  'status.needs-root': 'нужен root',
  'status.unsupported': 'не подходит',
  'status.unavailable': 'недоступно',
  'status.denied': 'запрещено',
  'status.skipped': 'пропущено',
  'status.failed': 'ошибка',

  'risk.low': 'низкий',
  'risk.medium': 'средний',
  'risk.high': 'высокий',

  'modal.applyTitle': 'Применить изменений ({count}) на {device}?',
  'modal.applyBody': 'Сначала будет записан снимок, поэтому всё можно откатить.',
  'modal.applyHint': 'y применить   n отмена',
  'modal.restoreTitle': 'Восстановить {kind} {id}?',
  'modal.restoreBody': 'Будет записано обратно значений: {values}.',
  'modal.restoreHint': 'y восстановить   n отмена',
  'modal.infoHint': 'esc закрыть',
  'info.target': 'Цель',
  'info.value': 'Нужное значение',
  'info.current': 'На устройстве',
  'info.risk': 'Риск',
  'info.group': 'Группа',
  'info.type': 'Тип',
  'info.why': 'Что делает',
  'info.state': 'Состояние',

  'footer.toggle': 'переключить',
  'footer.apply': 'применить',
  'footer.checkpoint': 'точка',
  'footer.filter': 'фильтр',
  'footer.tabs': 'вкладки',
  'footer.quit': 'выход',
  'footer.click': 'клик',
  'footer.clickTwice': 'клик x2',
  'footer.clickWheel': 'клик/колесо',
  'footer.restore': 'восстановить',
  'footer.new': 'новая',
  'footer.refresh': 'обновить',
  'footer.root': 'root',
  'footer.rescan': 'перескан',
  'footer.info': 'описание',
  'footer.verify': 'проверка',
  'footer.lang': 'язык',
  'footer.fits': 'показать всё',

  'lang.header': 'Язык',
  'lang.current': 'сейчас: {language}',
  'lang.available': 'доступно: en (English), ru (Русский)',
  'lang.unknown': 'Неизвестный язык "{value}". Используйте en или ru.',
  'lang.saved': 'язык переключён на {language}',

  'cmd.setup': 'Найти adb или скачать официальные platform-tools в .adbtune/tools',
  'cmd.devices': 'Показать подключённые устройства и их состояние',
  'cmd.scan': 'Прочитать модель, версию Android, SDK и прошивку',
  'cmd.list': 'Показать правила и их применимость к устройству',
  'cmd.status': 'Сравнить каждое подходящее правило с текущим состоянием устройства',
  'cmd.fastfetch': 'Сводка об устройстве в стиле fastfetch рядом с логотипом бренда телефона',
  'cmd.verify': 'Проверить на самом устройстве, включено правило или выключено',
  'cmd.info': 'Описание правила: цель, нужное значение, текущее состояние и смысл',
  'cmd.apply': 'Применить профиль (safe, tune, debloat, everything)',
  'cmd.profiles': 'Список встроенных профилей',
  'cmd.snapshots': 'Список локальных снимков',
  'cmd.rollback': 'Восстановить значения из снимка (по умолчанию последний)',
  'cmd.ui': 'Открыть полноэкранный визуальный интерфейс',
  'cmd.checkpoint': 'Записать текущее состояние всех подходящих правил',
  'cmd.lang': 'Показать или выбрать язык интерфейса (en, ru)',
  'cmd.shell': 'Выполнить произвольную shell-команду на устройстве',
  'cmd.install': 'Установить APK через adb install',
  'cmd.uninstall': 'Удалить пакет через adb uninstall',
  'cmd.push': 'Скопировать файл с компьютера на устройство',
  'cmd.pull': 'Скопировать файл с устройства на компьютер',
  'cmd.screenshot': 'Сохранить скриншот в PNG через screencap',
  'cmd.logcat': 'Показать последние строки лога (logcat -d)',
  'cmd.keyevent': 'Отправить событие клавиши, например KEYCODE_HOME',
  'cmd.reboot': 'Перезагрузить устройство, при желании в recovery или bootloader',
  'cmd.tcpip': 'Перезапустить adbd в режиме TCP на указанном порту',
  'cmd.usb': 'Перезапустить adbd в режиме USB',
  'cmd.connect': 'Подключиться к устройству по TCP, host:port',
  'cmd.disconnect': 'Разорвать TCP-подключение',
  'cmd.adb': 'Передать любую другую команду adb без изменений, например adbtune adb shell getprop',

  'fetch.os': 'ОС',
  'fetch.device': 'Устройство',
  'fetch.brand': 'Бренд',
  'fetch.rom': 'Прошивка',
  'fetch.root': 'Root',
  'fetch.shell': 'Shell',
  'fetch.battery': 'Батарея',
  'fetch.serial': 'Серийник',
  'fetch.rootAdb': 'adb root',
  'fetch.rootSu': 'su есть',
  'fetch.rootNone': 'нет',

  'verify.header': 'Проверка на устройстве',
  'verify.col.rule': 'Правило',
  'verify.col.expected': 'Нужно',
  'verify.col.device': 'На устройстве',
  'verify.col.result': 'Результат',
  'verify.on': 'вкл',
  'verify.off': 'выкл',
  'verify.match': 'совпадает',
  'verify.mismatch': 'не применено',
  'verify.missing': 'не установлено',
  'verify.unreadable': 'недоступно',
  'verify.summary': 'совпадает {match}, не применено {mismatch}, не установлено {missing}, недоступно {unreadable}',
  'verify.strict': 'Строгая проверка не пройдена: правил не в нужном состоянии — {count}.',
  'verify.allGood': 'Все подходящие правила находятся в нужном состоянии.',

  'info.header': 'Правило {id}',
  'info.notFound': 'Неизвестное правило "{id}". Список id: `adbtune list`.',
  'info.device': 'Устройство: {device}',
  'type.setting': 'параметр настроек',
  'type.package': 'предустановленное приложение',
  'type.command': 'shell-команда',

  'group.performance': 'производительность',
  'group.display': 'экран',
  'group.developer-overlay': 'оверлей разработчика',
  'group.input': 'ввод',
  'group.sound': 'звук',
  'group.notifications': 'уведомления',
  'group.root': 'root',
  'group.social': 'соцсети',
  'group.google-apps': 'приложения Google',
  'group.assistant': 'ассистент',
  'group.oem-apps': 'приложения производителя',
  'group.telemetry': 'телеметрия',
  'group.oem-store': 'магазин производителя',
  'group.custom-rom': 'кастомная прошивка',

  'adb.unknownDevice': 'Нет целевого устройства. Подключите телефон или укажите --serial.',
  'adb.rebootScheduled': 'Перезагрузка запрошена ({mode}). Устройство на время пропадёт из adb.',
  'adb.rebootConfirm': 'Перезагрузить {device} сейчас? [y/N] ',
  'adb.installDone': 'Установлено: {path}.',
  'adb.uninstallDone': 'Удалено: {package}.',
  'adb.uninstallConfirm': 'Удалить {package} с устройства? [y/N] ',
  'adb.pushed': '{local} -> {remote}',
  'adb.pulled': '{remote} -> {local}',
  'adb.screenshotDone': 'Скриншот сохранён: {file} ({size} КБ).',
  'adb.screenshotEmpty': 'screencap не вернул PNG.',
  'adb.logEmpty': 'logcat пуст.',
  'adb.keySent': 'Отправлено: {key}.',
  'adb.tcpip': 'adbd перезапущен на TCP-порту {port}. Подключение: `adbtune connect <ip>:{port}`.',
  'adb.usb': 'adbd перезапущен в режиме USB.',
  'adb.connected': '{target}',
  'adb.disconnected': '{target}',
};

const DICTS = { en: EN, ru: RU };

let current = 'en';
let ruleTranslations = null;

export function normalizeLang(value) {
  const text = String(value || '').trim().toLowerCase();
  if (!text) return null;
  if (text === 'ru' || text.startsWith('rus') || text === 'рус' || text.startsWith('русск')) return 'ru';
  if (text === 'en' || text.startsWith('eng') || text === 'англ' || text.startsWith('англ')) return 'en';
  return null;
}

export function configFile() {
  return join(stateDir(), 'config.json');
}

function readConfig() {
  try {
    return JSON.parse(readFileSync(configFile(), 'utf8'));
  } catch {
    return {};
  }
}

function writeConfig(patch) {
  const merged = { ...readConfig(), ...patch };
  mkdirSync(stateDir(), { recursive: true });
  writeFileSync(configFile(), `${JSON.stringify(merged, null, 2)}\n`);
}

/** Explicit --lang wins, then ADBTUNE_LANG, then the saved preference. */
export function detectLang(argv = process.argv) {
  let flagged = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i]);
    if (arg === '--lang' && argv[i + 1]) flagged = argv[i + 1];
    else if (arg.startsWith('--lang=')) flagged = arg.slice('--lang='.length);
  }
  return normalizeLang(flagged) || normalizeLang(process.env.ADBTUNE_LANG) || normalizeLang(readConfig().lang) || 'en';
}

export function setLang(value, { persist = false } = {}) {
  const normalized = normalizeLang(value);
  if (!normalized) return false;
  current = normalized;
  if (persist) writeConfig({ lang: normalized });
  return true;
}

export function getLang() {
  return current;
}

export function languageName(lang = current) {
  return LANGUAGES[lang] || lang;
}

export function t(key, params = {}) {
  const text = DICTS[current]?.[key] ?? EN[key] ?? key;
  return String(text).replace(/\{(\w+)\}/g, (match, name) => (params[name] === undefined ? match : String(params[name])));
}

function translations() {
  if (ruleTranslations !== null) return ruleTranslations;
  try {
    const raw = JSON.parse(readFileSync(join(DATA_DIR, 'ru.json'), 'utf8'));
    ruleTranslations = raw.rules || {};
  } catch {
    ruleTranslations = {};
  }
  return ruleTranslations;
}

/** Returns the rule with localized name/why/groupLabel, keeping ids and targets untouched. */
export function localizeRule(rule) {
  const base = {
    ...rule,
    groupLabel: rule.group ? t(`group.${rule.group}`) : '',
  };
  if (current === 'en') return base;
  const entry = translations()[rule.id];
  if (!entry) return base;
  return {
    ...base,
    name: entry.name || base.name,
    why: entry.why || base.why,
  };
}

export { readConfig, writeConfig };
