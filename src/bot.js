import { createLoginCode } from './auth.js';
import { DEFAULT_ASSOCIATION_NAME, displayName, neshanUrl, orderAmount, SUPPORT_CONTACT, SUPPORT_STATUSES } from './store.js';
import { configuredStudentNumberLength, isFumStudent, isValidStudentNumber, normalizeEntranceYear, normalizeStudentNumber, pricingGroupLabel, studentTariffAudience } from './pricing.js';
import { formatEventSchedule } from '../public/jalali.js';
import { telegramFetch } from './telegram-api.js';
import { telegramReceipt } from './telegram-ingress.js';
import { teamBot } from './team-bot.js';
import { createWebRegistrationCode } from './web-registration.js';

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const STATUS = { reserved: 'در انتظار رسید', pending: 'در انتظار بررسی', approved: 'تأیید شده', rejected: 'رد شده', cancelled: 'لغو شده', expired: 'مهلت گذشته' };
const FACULTIES = ['ادبیات و علوم انسانی', 'الهیات و معارف اسلامی', 'حقوق و علوم سیاسی', 'دامپزشکی', 'علوم', 'علوم اداری و اقتصادی', 'علوم تربیتی و روانشناسی', 'علوم ریاضی', 'علوم ورزشی', 'کشاورزی', 'معماری و شهرسازی', 'منابع طبیعی و محیط زیست', 'مهندسی', 'هنر نیشابور'];
const YES_NO = [[{ text: 'بله', callback_data: 's:yes' }, { text: 'خیر', callback_data: 's:no' }]];
const FULL_NAME_PROMPT = 'نام و نام خانوادگی‌تان را با فاصله در یک پیام بفرستید.\nمثال: سارا احمدی';
const PHONE_PROMPT = '📱 شمارهٔ تماس\n\nبرای فرستادن شمارهٔ همین حساب تلگرام، «ارسال شماره من» را بزنید.';
const PHONE_KEYBOARD = { keyboard: [[{ text: 'ارسال شماره من', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true };
const MENU = { keyboard: [[{ text: 'رویدادها' }, { text: 'بلیت‌های من' }], [{ text: 'حساب من' }, { text: 'راهنما' }], [{ text: 'تیکت‌های من' }]], resize_keyboard: true };
const EVENT_LINK_PREFIX = 'getTicket_';
const EVENT_LINK_PAGE_SIZE = 20;
const eventQuestionButton = eventId => ({ text: 'پرسش از مهمان', callback_data: `eq:${eventId}` });
const MESSAGE_LIMIT = 4000;
const CAPTION_LIMIT = 1024;
const ACCOUNT_REQUIRED = '👤 برای ادامه به حساب کاربری نیاز دارید.\n\nبرای ساخت حساب، /add_account را بفرستید.';
const STUDENT_NUMBER_PROMPT = '🎓 شمارهٔ دانشجویی فردوسی را بفرستید.';
const notFumKeyboard = updateId => ({
  inline_keyboard: [[{ text: 'دانشجوی فردوسی نیستم', callback_data: `fum:no:${updateId}` }]],
});
const STUDENT_RATE_NOTE = 'این تعرفه بر اساس اطلاعات خوداظهاری حساب شماست و از دانشگاه استعلام نمی‌شود.';
const PAYMENT_INSTRUCTIONS = 'اطلاعات واریز در توضیحات رویداد آمده است.';
const UNKNOWN_COMMAND = 'این دستور موجود نیست یا اجازه اجرای آن را ندارید';
const BOT_USERNAME_CACHE_MS = 60 * 60 * 1000;

export function eventRegistrationLink(username, id) {
  return `https://t.me/${username}?start=${EVENT_LINK_PREFIX}${id}`;
}

let botIdentity;
async function botUsername(env) {
  const token = env.BOT_TOKEN;
  if (!token) throw new Error('BOT_TOKEN is not configured');
  if (botIdentity?.token === token && botIdentity.expiresAt > Date.now()) return botIdentity.username;
  const response = await telegramFetch(env, 'getMe', { signal: AbortSignal.timeout(10000) });
  const data = await response.json();
  const username = data.result?.username;
  if (!response.ok || !data.ok || typeof username !== 'string' || !/^[A-Za-z0-9_]{5,32}$/.test(username)) {
    throw new Error('Telegram getMe did not return a valid bot username');
  }
  botIdentity = { token, username, expiresAt: Date.now() + BOT_USERNAME_CACHE_MS };
  return username;
}

function digits(value = '') {
  return String(value).replace(/[۰-۹٠-٩]/g, c => String(Math.max(FA_DIGITS.indexOf(c), AR_DIGITS.indexOf(c))));
}
function shortTicketCode(value) {
  const code = String(value || '');
  return /^\d{8}$/.test(code) ? code : '';
}
function ownerIds(env) {
  return String(env.OWNER_IDS || '').split(',').map(x => x.trim()).filter(Boolean);
}
const paragraphs = (...parts) => parts.filter(Boolean).join('\n\n');
const commandGuide = (title, entries) => paragraphs(title, entries.map(([label, command]) => `${label}: \u2066${command}\u2069`).join('\n'));
async function roleOf(id, env, store) {
  if (ownerIds(env).includes(String(id))) return 'owner';
  return (await store.getAdmin(id))?.role || 'user';
}
function positive(value) {
  const n = Number(digits(value));
  if (!Number.isSafeInteger(n) || n < 1) throw new Error('شناسه یا تعداد را به صورت عدد مثبت وارد کنید');
  return n;
}
function yes(value) {
  const t = String(value).trim().toLowerCase();
  if (['بله', 'yes', 'true', '1', '۱'].includes(t)) return 1;
  if (['خیر', 'نه', 'no', 'false', '0', '۰'].includes(t)) return 0;
  throw new Error('مقدار را بله یا خیر وارد کنید');
}
function name(value) {
  const text = String(value || '').trim();
  if (text.length < 2 || text.length > 80 || /[\u0000-\u001f]/u.test(text)) throw new Error('نام را با طول ۲ تا ۸۰ نویسه وارد کنید');
  return text;
}
function money(value) { return Number(value || 0).toLocaleString('fa-IR'); }
function invalidStudentNumber(exactLength) {
  return new Error(`شمارهٔ دانشجویی را با ${money(exactLength)} رقم وارد کنید. صفرهای ابتدای شماره را هم بنویسید.`);
}
function link(env, path) { return String(env.PUBLIC_URL || '').replace(/\/$/, '') + path; }
function profileOf(user) {
  if (user?.profile && typeof user.profile === 'object') return user.profile;
  try { return JSON.parse(user?.profile_json || '{}'); } catch { return {}; }
}
function stateData(state) {
  if (state?.data && typeof state.data === 'object') return state.data;
  try { return JSON.parse(state?.data || state?.data_json || '{}'); } catch { return {}; }
}
function userText(user) {
  const p = profileOf(user);
  const contact = [`شناسه: ${user.id}`, `نام و نام خانوادگی: ${displayName(user) || 'ثبت نشده'}`, `تلفن: ${user.phone || 'ثبت نشده'}`];
  const education = [];
  for (const [key, title] of [['is_fum_student', 'دانشجوی دانشگاه فردوسی مشهد؟'], ['is_student', 'دانشجو هستید؟'], ['is_mashhad_student', 'در دانشگاهی در مشهد تحصیل می‌کنید؟'], ['is_graduate_student', 'فارغ‌التحصیل هستید؟'], ['is_student_relative', 'عضو خانواده دانشجویان یا کارکنان فردوسی هستید؟'], ['university_name', 'دانشگاه'], ['student_number', 'شماره دانشجویی'], ['fum_faculty', 'دانشکده'], ['entrance_year', 'سال ورود'], ['is_mast_phd', 'دانشجوی کارشناسی ارشد یا دکتری هستید؟'], ['student_major', 'رشته']]) {
    if (p[key] !== undefined && p[key] !== '' && !(p.is_fum_student && ['is_student', 'is_mashhad_student', 'is_graduate_student', 'is_student_relative', 'university_name'].includes(key))) education.push(`${title}${key.startsWith('is_') ? '' : ':'} ${typeof p[key] === 'boolean' || typeof p[key] === 'number' && key.startsWith('is_') ? p[key] ? 'بله' : 'خیر' : p[key]}`);
  }
  return paragraphs(contact.join('\n'), education.length && `🎓 اطلاعات تحصیلی\n${education.join('\n')}`);
}
const tehranDate = new Intl.DateTimeFormat('fa-IR', { timeZone: 'Asia/Tehran', calendar: 'persian', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
function eventTime(value) {
  if (!value) return 'اعلام نشده';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return tehranDate.format(date);
}
function eventText(event, { forAdmin = false, includeDescription = true } = {}) {
  const prices = event.pricing_mode === 'differentiated'
    ? `🎫 قیمت هر بلیت\n${event.fum_student_entrance_year ? 'سایر شرکت‌کننده‌ها' : 'عموم'}: ${money(event.price)} تومان\n${studentTariffAudience(event.fum_student_entrance_year)}: ${money(event.fum_student_price)} تومان`
    : event.is_paid && Number(event.price) > 0 ? `🎫 ${event.team_registration ? 'هزینهٔ کل تیم' : 'قیمت هر بلیت'}: ${money(event.price)} تومان` : '🎫 ثبت‌نام رایگان است.';
  const address = event.address || event.place_address;
  const mapUrl = neshanUrl(event.place_map_url);
  const venue = event.attendance_mode === 'online'
    ? ['💻 برگزاری آنلاین', 'لینک جلسه پس از تأیید ثبت‌نام در صفحهٔ بلیت در دسترس است.']
    : [`📍 مکان: ${event.place_name || 'اعلام نشده'}`, address ? `نشانی: ${address}` : '', mapUrl ? `موقعیت در نشان: ${mapUrl}` : ''];
  const schedule = [
    `🕒 ${formatEventSchedule(event.starts_at, event.ends_at) || 'زمان برگزاری اعلام نشده'}`,
    ...venue,
  ].filter(Boolean).join('\n');
  const registration = [
    forAdmin ? `شناسه: ${event.id}` : '',
    forAdmin ? `ظرفیت: ${event.capacity}` : '',
    forAdmin && event.remaining != null ? `ظرفیت باقی‌مانده: ${event.remaining}` : '',
    event.team_registration ? `تعداد اعضای هر تیم با سرپرست: ${event.team_min_members} تا ۳ نفر` : `سقف بلیت برای هر نفر: ${event.max_per_user}`,
    `وضعیت ثبت‌نام: ${event.registration_open ? 'فعال' : 'غیرفعال'}`,
    event.registration_closes_at ? `مهلت ثبت‌نام: ${eventTime(event.registration_closes_at * 1000)}` : '',
  ].filter(Boolean).join('\n');
  return paragraphs(`📅 ${event.name}`, includeDescription && event.description, schedule, registration, prices);
}
function orderText(order, prefixName = true) {
  const amount = orderAmount(order);
  return paragraphs(
    prefixName && `🎫 نام رویداد: ${order.event_name || 'رویداد'}`,
    order.attendance_mode === 'online' && '💻 برگزاری آنلاین',
    `وضعیت: ${STATUS[order.status] || order.status}\nشناسه سفارش: ${order.id}`,
    order.team_registration ? `تیم: ${order.team_name}\nتعداد اعضا: ${money(order.quantity)}\nمبلغ کل تیم: ${money(amount)} تومان`
      : `گروه تعرفه: ${pricingGroupLabel(order.pricing_group, { entranceYear: order.fum_student_entrance_year })}\nقیمت هر بلیت: ${money(order.unit_price)} تومان\nتعداد بلیت: ${order.quantity}\nمبلغ کل: ${money(amount)} تومان`,
  );
}
const paymentGuide = (event, order, reply = false) => paragraphs(
  `💳 راهنمای واریز\n${event.payment_instructions || PAYMENT_INSTRUCTIONS}`,
  order.expires_at && `⏳ مهلت ارسال رسید: ${eventTime(order.expires_at * 1000)}`,
  reply ? 'در پاسخ به همین پیام، عکس یا فایل PDF رسید را بفرستید.' : 'رسید واریز را به‌صورت عکس یا فایل PDF همین‌جا بفرستید.',
);
function csv(rows, columns) {
  const cell = v => {
    let text = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  return '\uFEFF' + [columns.map(c => cell(c[1])).join(','), ...rows.map(row => columns.map(c => cell(typeof c[0] === 'function' ? c[0](row) : row[c[0]])).join(','))].join('\r\n');
}

export async function notifyOrder(order, env, store, key = `order:${order.id}`, approvedMessage = '✅ ثبت‌نام شما تأیید شد.') {
  if (!order) return;
  const tickets = order.tickets || (await store.getOrder(order.id))?.tickets || [];
  if (order.status !== 'approved') {
    const outcome = order.status === 'rejected' ? 'ℹ️ پرداخت این سفارش تأیید نشد.' : '';
    await store.enqueue('sendMessage', { chat_id: order.user_id, text: paragraphs(outcome, orderText(order)) }, `${key}:${order.status}`);
    return;
  }
  const mapUrl = neshanUrl(order.place_map_url);
  for (let start = 0; start < Math.max(tickets.length, 1); start += 20) {
    const ticketButtons = tickets.slice(start, start + 20).map((ticket, i) => [
      { text: tickets.length === 1 ? 'بلیت' : `بلیت ${start + i + 1}`, url: link(env, `/ticket/${ticket.token}`) }
    ]);
    if (mapUrl) ticketButtons.push([{ text: 'موقعیت مکان در نشان', url: mapUrl }]);
    if (start === 0 && order.team_registration) ticketButtons.push([{ text: 'مدیریت اعضای تیم', callback_data: `tm:manage:${order.id}` }]);
    if (start === 0 && order.questions_open) ticketButtons.push([eventQuestionButton(order.event_id)]);
    await store.enqueue('sendMessage', {
      chat_id: order.user_id,
      text: paragraphs(
        `🎫 نام رویداد: ${order.event_name || 'رویداد'}\n${approvedMessage}`,
        orderText(order, false),
        order.attendance_mode === 'online'
          ? 'برای دیدن لینک جلسه، صفحهٔ بلیت را باز کنید.'
          : 'برای دیدن بلیت و کد QR، دکمهٔ بلیت را بزنید.',
        order.event_id && `برای فعال کردن یادآوری: /remind ${order.event_id}\nبرای لغو: /unremind ${order.event_id}`,
      ),
      reply_markup: { inline_keyboard: ticketButtons }
    }, `${key}:approved:${start}`);
  }
}

export async function handleUpdate(update, env, store) {
  const message = update.message;
  const callback = update.callback_query;
  const from = callback?.from || message?.from;
  if (!from || from.is_bot) return;
  const chat = callback?.message?.chat || message?.chat;
  if (!chat) return;
  const updateKey = `update:${update.update_id}`;
  const role = await roleOf(from.id, env, store);
  const isAdmin = role === 'admin' || role === 'owner';
  const isChecker = isAdmin || role === 'checkin';
  const eventStaff = !isChecker && await store.hasEventAccess(from.id);
  const send = (text, markup = undefined, tag = 'reply', chatId = chat.id) => store.enqueue('sendMessage', { chat_id: chatId, text: String(text).slice(0, MESSAGE_LIMIT), ...(markup ? { reply_markup: markup } : {}) }, `${updateKey}:${tag}`);
  const sendPhoto = (source, caption, markup, options = {}) => store.enqueue('sendPhoto', {
    chat_id: chat.id, ...source, caption, ...(markup ? { reply_markup: markup } : {}), ...options,
  }, `${updateKey}:photo`);
  const answer = (text = '') => callback && store.enqueue('answerCallbackQuery', { callback_query_id: callback.id, text: text.slice(0, 190) }, `${updateKey}:answer`);
  const panel = async () => {
    if ((!isChecker && !eventStaff) || chat.type !== 'private') return send('🔒 پنل فقط برای افراد مجاز و از گفت‌وگوی خصوصی ربات در دسترس است.');
    const token = await createLoginCode(store.db, from.id);
    await send('🔐 ورود به پنل\n\nاین لینک اختصاصی است و مدت کوتاهی اعتبار دارد. آن را برای کسی نفرستید.', { inline_keyboard: [[{ text: 'ورود به پنل مدیریت', url: link(env, `${eventStaff ? '/event-team.html' : '/admin'}#login=${token}`) }]] });
  };
  const financePanel = async () => {
    if (chat.type !== 'private') return send('این دستور را در گفت‌وگوی خصوصی با ربات بفرستید.');
    if (!isAdmin) return send(isChecker ? '🔒 بخش امور مالی فقط برای مدیران رویداد در دسترس است.' : UNKNOWN_COMMAND);
    if (String(env.FINANCE_ENABLED || '') !== '1') return send('بخش امور مالی در حال حاضر غیرفعال است.');
    const token = await createLoginCode(store.db, from.id);
    await send('🔐 ورود به بخش امور مالی\n\nاین لینک اختصاصی است و مدت کوتاهی اعتبار دارد. آن را برای کسی نفرستید.', {
      inline_keyboard: [[{ text: 'ورود به امور مالی', url: link(env, `/admin#login=${token}&view=finance`) }]],
    });
  };
  const needAccount = async () => {
    const user = await store.getUser(from.id);
    if (!user?.phone) {
      await send(ACCOUNT_REQUIRED);
      return null;
    }
    return user;
  };
  const showEvents = async (offset = 0) => {
    const events = await store.listEvents({ activeOnly: true, limit: 20, offset });
    if (!events.length) return send('📅 فعلاً ثبت‌نام هیچ رویدادی باز نیست.', MENU);
    const buttons = events.map(e => [{ text: `${e.attendance_mode === 'online' ? 'آنلاین · ' : ''}${e.name}`.slice(0, 70), callback_data: `e:${e.id}` }]);
    if (events.length === 20) buttons.push([{ text: 'صفحه بعد', callback_data: `le:${offset + 20}` }]);
    if (offset > 0) buttons.push([{ text: 'صفحه قبل', callback_data: `le:${Math.max(0, offset - 20)}` }]);
    await send('📅 رویدادهای فعال\n\nبرای دیدن جزئیات و رزرو بلیت، رویداد را انتخاب کنید.', { inline_keyboard: buttons });
  };
  const showEventLinks = async (offset = 0) => {
    const events = await store.listEventSummaries({ limit: EVENT_LINK_PAGE_SIZE + 1, offset });
    const buttons = events.slice(0, EVENT_LINK_PAGE_SIZE).map(event => {
      const title = Array.from(event.name).slice(0, 40).join('');
      const status = event.registration_open ? 'فعال' : 'غیرفعال';
      return [{ text: `${title} · ${status} · #${event.id}`, callback_data: `el:${event.id}` }];
    });
    if (events.length > EVENT_LINK_PAGE_SIZE) buttons.push([{ text: 'صفحه بعد', callback_data: `elp:${offset + EVENT_LINK_PAGE_SIZE}` }]);
    if (offset > 0) buttons.push([{ text: 'صفحه قبل', callback_data: `elp:${Math.max(0, offset - EVENT_LINK_PAGE_SIZE)}` }]);
    if (!buttons.length) return send('رویدادی ثبت نشده است', MENU);
    return send('🔗 لینک ثبت‌نام رویداد\n\nرویداد را از فهرست انتخاب کنید.', { inline_keyboard: buttons });
  };
  const sendEventLink = async eventId => {
    const event = await store.getEventSummary(positive(eventId));
    if (!event) return send('رویداد پیدا نشد یا بایگانی شده است', MENU);
    const username = await botUsername(env);
    const url = eventRegistrationLink(username, event.id);
    const status = event.registration_open ? '' : 'پس از باز شدن ثبت‌نام، همین لینک کار می‌کند.';
    return send(paragraphs(`🔗 لینک ثبت‌نام «${event.name}»`, url, status), {
      inline_keyboard: [[{ text: 'کپی لینک ثبت‌نام', copy_text: { text: url } }]],
    });
  };
  const sendEventDetails = async (event, extra, markup) => {
    const details = paragraphs(eventText(event), extra);
    let poster;
    if (event.poster_url?.startsWith('data:')) poster = { _eventPosterId: event.id };
    else if (/^https?:\/\//i.test(event.poster_url)) poster = { photo: event.poster_url };
    const prioritizeText = Boolean(env.DEFER_TELEGRAM_JOBS || env.QUEUE_LANES);
    if (poster && !prioritizeText && details.length <= CAPTION_LIMIT) return sendPhoto(poster, details, markup, { _fallbackToText: true });
    if (poster && !prioritizeText) await sendPhoto(poster, `📅 ${event.name}`);
    if (poster && prioritizeText) {
      let caption = details;
      let followup = '';
      if (details.length > CAPTION_LIMIT) {
        caption = paragraphs(eventText(event, { includeDescription: false }), extra);
        followup = event.description && `📝 توضیحات «${event.name}»\n\n${event.description}`;
        if (caption.length > CAPTION_LIMIT) {
          if (details.length > MESSAGE_LIMIT && event.description) {
            await send(followup, undefined, 'event_description');
            followup = caption;
          } else {
            followup = details;
          }
          caption = paragraphs(`📅 ${event.name}`, extra);
        }
      }
      await store.enqueue('sendMessage', {
        chat_id: chat.id, text: caption, reply_markup: markup, _attachPoster: poster,
      }, `${updateKey}:reply`);
      if (followup) await send(followup, undefined, 'event_more_details');
      return;
    }
    if (details.length > MESSAGE_LIMIT && event.description) {
      await send(`📝 توضیحات «${event.name}»\n\n${event.description}`, undefined, 'event_description');
      await send(paragraphs(eventText(event, { includeDescription: false }), extra), markup);
    } else {
      await send(details, markup);
    }
  };
  const selectEvent = async (eventId, { begin = false, afterSignup = false } = {}) => {
    const id = positive(eventId);
    let pricing;
    try {
      pricing = await store.getEventPricing(from.id, id, env.FUM_STUDENT_NUMBER_LENGTH, { requirePhone: true, allowGuest: true });
    } catch (error) {
      if (afterSignup && error.code === 'EVENT_INACTIVE') return transition('idle', {}, `ℹ️ ${error.message}`, MENU);
      throw error;
    }
    const { event } = pricing;
    if (event.remaining-await store.otherWaitlistHold(event.id,from.id)<(event.team_registration?event.team_min_members:1) && (!event.is_paid||env.VERIFICATION_CHAT) && !pricing.account_required) {
      return sendEventDetails(event,`ظرفیت تکمیل است. برای ورود به فهرست انتظار: /waitlist ${event.id} ${event.team_registration?event.team_min_members:1}\nبرای انصراف: /unwaitlist ${event.id}`,MENU);
    }
    if (pricing.account_required) {
      if (!begin) return sendEventDetails(event, '', { inline_keyboard: [[{ text: 'ثبت‌نام', callback_data: `register:${id}` }]] });
      const existing = await store.getState(from.id);
      if (existing?.step.startsWith('signup:')) {
        return transition(existing.step, { ...stateData(existing), registration_event_id: id },
          '👤 مرحلهٔ فعلی ساخت حساب را ادامه دهید. پس از تکمیل حساب، به همین رویداد برمی‌گردید.');
      }
      return startSignup(id);
    }
    if (event.team_registration) {
      if (!begin && !afterSignup) return sendEventDetails(event, 'ثبت‌نام و پرداخت را سرپرست تیم انجام می‌دهد.',
        { inline_keyboard: [[{ text: 'ثبت‌نام یا ادامهٔ ثبت‌نام تیم', callback_data: `register:${id}` }]] });
      return team.begin(id);
    }
    if (pricing.requires_tariff_choice) {
      return transition('choose_event_tariff', { event_id: id }, paragraphs(
        `🎫 تعرفهٔ ثبت‌نام «${event.name}»`,
        'دانشجوی دانشگاه فردوسی مشهد هستید؟',
      ), { inline_keyboard: [[
        { text: event.fum_student_entrance_year ? 'بله، دانشجوی فردوسی هستم' : `دانشجوی فردوسی · ${money(event.fum_student_price)} تومان`, callback_data: `tariff:y:${id}` },
        { text: event.fum_student_entrance_year ? 'خیر' : `عموم · ${money(event.price)} تومان`, callback_data: `tariff:n:${id}` },
      ]] }, event);
    }
    if (pricing.requires_entrance_year) return promptFumEntranceYear(event);
    if (pricing.requires_student_number) return promptFumStudentNumber(event.id, false, event);
    if (pricing.unit_price > 0 && !env.VERIFICATION_CHAT) {
      const message = 'ℹ️ ثبت‌نام این رویداد موقتاً بسته است. بخش بررسی پرداخت هنوز آماده نیست.';
      return afterSignup ? transition('idle', {}, message, MENU) : send(message);
    }
    const appliedPrice = event.pricing_mode === 'differentiated' && paragraphs(
      `تعرفهٔ شما: ${pricingGroupLabel(pricing.pricing_group, { entranceYear: event.fum_student_entrance_year })}\nقیمت هر بلیت برای شما: ${money(pricing.unit_price)} تومان`,
      pricing.pricing_group === 'fum_student' && STUDENT_RATE_NOTE,
    );
    const form=await store.getRegistrationForm(event.id);
    if(form.fields.length) {
      const field=form.fields[0];
      await sendEventDetails(event,'پرسش ثبت‌نام: '+field.label+(field.type==='yesno'?' (بله یا خیر)':'')+(!field.required?' · برای رد کردن «-» بفرستید.':''));
      return store.setState(from.id,'registration_form',{event_id:event.id,revision:form.revision,answers:[],last_update_id:update.update_id});
    }
    const nextStep = 'تعداد بلیت مورد نظر را وارد کنید.\nبرای انصراف، /cancel را بفرستید.';
    const markup = event.questions_open && await store.getEventQuestionAccess(event.id, from.id)
      ? { inline_keyboard: [[eventQuestionButton(event.id)]] } : undefined;
    await sendEventDetails(event, paragraphs(appliedPrice, nextStep), markup);
    await store.setState(from.id, 'reserve_quantity', { event_id: event.id, last_update_id: update.update_id });
  };
  const showOrders = async (offset = 0) => {
    if (!await needAccount()) return;
    const orders = await store.listOrders({ userId: from.id, limit: 15, offset });
    if (!orders.length) return send('🎫 هنوز سفارشی ثبت نکرده‌اید.\n\nبرای دیدن رویدادهای قابل رزرو، «رویدادها» را بزنید.', MENU);
    const buttons = orders.map(o => [{ text: `${o.event_name || 'سفارش'} ${STATUS[o.status] || o.status}`.slice(0, 65), callback_data: `o:${o.id}` }]);
    if (orders.length === 15) buttons.push([{ text: 'صفحه بعد', callback_data: `ls:${offset + 15}` }]);
    if (offset > 0) buttons.push([{ text: 'صفحه قبل', callback_data: `ls:${Math.max(0, offset - 15)}` }]);
    await send('🎫 بلیت‌ها و سفارش‌های من\n\nبرای دیدن وضعیت سفارش یا باز کردن بلیت، یکی را انتخاب کنید.', { inline_keyboard: buttons });
  };
  const transition = async (step, data, text, markup, event) => {
    if (event?.poster_url) await sendEventDetails(event, text, markup);
    else await send(text, markup);
    await store.setState(from.id, step, { ...data, last_update_id: update.update_id });
  };
  const finishQuestion = (data, text) => transition(data.resume?.step || 'idle', data.resume?.data || {}, text, MENU);
  const beginSupport = async (orderId, title, isTeam = false) => {
    const state = await store.getState(from.id);
    const data = stateData(state);
    const samePayment = state?.step === 'payment_receipt' && data.order_id === orderId;
    const resume = state?.step === 'support_message' ? data.resume : state && !samePayment ? { step: state.step, data } : null;
    return transition('support_message', { order_id: orderId, resume }, paragraphs(
      isTeam ? `💬 پشتیبانی ثبت‌نام تیمی «${title}»` : `💬 پیگیری پرداخت «${title}»`,
      'توضیح را در یک پیام بفرستید. می‌توانید عکس یا PDF رسید را هم بفرستید و توضیح را در کپشن آن بنویسید.',
      'برای پیوست جداگانه، بعد از ثبت روی «مشاهده تیکت» و «ارسال پیام» بزنید.',
      'حداکثر ۱۰۰۰ نویسه و ۱۰ مگابایت. برای انصراف، /cancel را بفرستید.',
    ));
  };
  const showSupportTickets = async (offset = 0) => {
    const items = await store.listSupportTickets({ userId: from.id, limit: 16, offset });
    const keyboard = items.slice(0, 15).map(item => [{
      text: `#${item.id} · ${Array.from(item.event_name).slice(0, 36).join('')} · ${SUPPORT_STATUSES[item.status]}`, callback_data: `sp:v:${item.id}:0`,
    }]);
    if (items.length > 15) keyboard.push([{ text: 'صفحه بعد', callback_data: `sp:p:${offset + 15}` }]);
    if (offset) keyboard.push([{ text: 'صفحه قبل', callback_data: `sp:p:${Math.max(0, offset - 15)}` }]);
    await send(items.length ? '💬 تیکت‌های پشتیبانی شما' : 'تیکت پشتیبانی ثبت نشده است. پیگیری پرداخت از پیام انقضا یا سفارش در «بلیت‌های من» شروع می‌شود.',
      keyboard.length ? { inline_keyboard: keyboard } : MENU);
  };
  const showSupportTicket = async (ticket, offset) => {
    const messages = await store.listSupportMessages(ticket.id, { limit: 4, offset });
    const history = messages.slice(0, 3).reverse().map(item => [
      item.sender === 'user' ? 'شما' : 'پشتیبانی',
      item.text,
      item.has_file ? '📎 پیوست ثبت شده' : '',
    ].filter(Boolean).join('\n'));
    const keyboard = [[{ text: ticket.status === 'closed' ? 'باز کردن و پاسخ' : 'ارسال پیام', callback_data: `sp:r:${ticket.id}` }]];
    if (messages.length > 3) keyboard.push([{ text: 'پیام‌های قدیمی‌تر', callback_data: `sp:v:${ticket.id}:${offset + 3}` }]);
    if (offset) keyboard.push([{ text: 'پیام‌های تازه‌تر', callback_data: `sp:v:${ticket.id}:${Math.max(0, offset - 3)}` }]);
    await send(paragraphs(`💬 تیکت #${ticket.id} · ${ticket.event_name}\nوضعیت: ${SUPPORT_STATUSES[ticket.status]}`, ...history), { inline_keyboard: keyboard });
  };
  const association=env.ASSOCIATION_NAME?.trim();
  const startSignup = (eventId = null) => transition('signup:full_name', {
    profile: {}, username: from.username || '', quick_signup:Boolean(eventId||association), ...(eventId ? { registration_event_id: eventId } : {}),
  }, paragraphs('👤 ساخت حساب کاربری', eventId && 'پس از ساخت حساب، ثبت‌نام همین رویداد را ادامه می‌دهید.', FULL_NAME_PROMPT));
  const promptFumStudentNumber = async (eventId = null, chooseStudentTariff = false, event) => transition('fum_student_number',
    { event_id: eventId ? Number(eventId) : null, choose_student_tariff: chooseStudentTariff },
    STUDENT_NUMBER_PROMPT, notFumKeyboard(update.update_id), event);
  const promptFumEntranceYear = (event, chooseStudentTariff = false) => transition('fum_entrance_year',
    { event_id: event.id, choose_student_tariff: chooseStudentTariff },
    'سال ورود شمسی به دانشگاه فردوسی را چهاررقمی بفرستید.\nبرای انصراف، /cancel را بفرستید.', undefined, event);
  const saveFumEntranceYear = async (value, data) => {
    const user = await needAccount();
    if (!user) return;
    const event = await store.getEvent(data.event_id);
    if (!event?.registration_open || !event.fum_student_entrance_year || (!data.choose_student_tariff && !isFumStudent(user.profile)))
      return selectEvent(data.event_id, { afterSignup: true });

    const year = normalizeEntranceYear(value);
    if (year == null) throw new Error('سال ورود شمسی را چهاررقمی وارد کنید، مثلاً ۱۴۰۵.');
    const profile = { entrance_year: String(year) };
    if (data.choose_student_tariff) {
      Object.assign(profile, { is_fum_student: true, is_student: true, is_mashhad_student: true, university_name: 'دانشگاه فردوسی مشهد' });
    }
    await store.upsertUser({ id: from.id, profile });
    return selectEvent(event.id, { afterSignup: true });
  };
  const saveFumStudentNumber = async (value, data = {}) => {
    const user = await needAccount();
    if (!user) return;
    if (!data.choose_student_tariff && !isFumStudent(user.profile)) {
      await store.setState(from.id, 'idle', { last_update_id: update.update_id });
      return send('ℹ️ در حساب شما وضعیت دانشجویی فردوسی ثبت نشده است. تعرفهٔ عمومی برای این رویداد اعمال می‌شود.');
    }
    const number = normalizeStudentNumber(value);
    const exactLength = configuredStudentNumberLength(env.FUM_STUDENT_NUMBER_LENGTH);
    if (!isValidStudentNumber(number, exactLength)) {
      throw invalidStudentNumber(exactLength);
    }
    const profile = { student_number: number };
    if (data.choose_student_tariff) {
      Object.assign(profile, { is_fum_student: true, is_student: true, is_mashhad_student: true, university_name: 'دانشگاه فردوسی مشهد' });
    }
    await store.upsertUser({ id: from.id, username: user.username, profile });
    if (data.event_id) {
      await send('✅ شمارهٔ دانشجویی در حساب شما ذخیره شد.', undefined, 'student_number_saved');
      return selectEvent(data.event_id);
    }
    await store.setState(from.id, 'idle', { last_update_id: update.update_id });
    return send('✅ شمارهٔ دانشجویی در حساب شما ذخیره شد.', MENU);
  };
  const completeReservation = async (result, eventId) => {
    if (result.order.status === 'approved') {
      await notifyOrder({ ...result.order, tickets: result.tickets }, env, store);
      await store.setState(from.id, 'idle', { last_update_id: update.update_id });
      return;
    }
    const event = await store.getEvent(eventId);
    if (result.order.team_registration) return requestPaymentReceipt(result.order, event);
    if (await team.teams.needsReceiptPrompt(from.id)) {
      await store.setState(from.id, 'payment_receipt', { order_id: result.order.id, last_update_id: update.update_id });
      return requestPaymentReceipt(result.order, event, true);
    }
    await send(paragraphs('بلیت‌ها موقتاً برای شما رزرو شدند.', orderText(result.order), paymentGuide(event, result.order)),
      { inline_keyboard: [[{ text: 'لغو سفارش', callback_data: `c:${result.order.id}` }]] });
    await store.setState(from.id, 'payment_receipt', { order_id: result.order.id, last_update_id: update.update_id });
  };
  const team = teamBot({ store, userId: from.id, updateKey, send, transition, needAccount, completeReservation, canTakePayment: Boolean(env.VERIFICATION_CHAT) });
  const requestPaymentReceipt = (order, event, force = false) => order.team_registration || force
    ? team.prompt('receipt', order.id, paragraphs(orderText(order), paymentGuide(event, order, true)))
    : transition('payment_receipt', { order_id: order.id }, paragraphs(
      `مبلغ قابل پرداخت: ${money(orderAmount(order))} تومان`, paymentGuide(event, order)));
  const receivePayment = async (orderId, state) => {
    const receipt = telegramReceipt(message);
    if (!receipt) return send('📎 رسید را به‌صورت عکس یا فایل PDF بفرستید.');
    if ((receipt.file.file_size || 0) > 10 * 1024 * 1024) return send('حجم فایل بیشتر از ۱۰ مگابایت است. نسخهٔ کم‌حجم‌تری از رسید بفرستید.');
    if (!env.VERIFICATION_CHAT) return send(`ℹ️ بررسی پرداخت فعلاً در دسترس نیست.\n\n${env.ASSOCIATION_SUPPORT_CONTACT || (association?'با مسئول پشتیبانی همین انجمن تماس بگیرید.':SUPPORT_CONTACT)}`);
    const { file, type } = receipt;
    const order = await store.submitReceipt(orderId, from.id, file.file_id, type, `${updateKey}:receipt`);
    const price = order.team_registration ? `تیم: ${order.team_name}\nتعداد اعضا: ${money(order.quantity)}`
      : `گروه تعرفه هنگام سفارش: ${pricingGroupLabel(order.pricing_group, { entranceYear: order.fum_student_entrance_year })}\nتعداد بلیت درخواستی: ${order.quantity}\nتعداد بلیت‌های قبلاً خریداری‌شده: ${await store.countApprovedTickets(from.id, order.event_id)}\nمبلغ هر بلیت مورد انتظار: ${money(order.unit_price)} تومان`;
    const receiptCaption = paragraphs('🧾 رسید در انتظار بررسی', [
      `کد سفارش: ${order.id}`, `شناسه کاربر: ${order.user_id}`, `نام و نام خانوادگی: ${displayName(order) || 'ثبت نشده'}`,
    ].join('\n'), [
      `نام رویداد: ${order.event_name || 'نامشخص'}`,
      order.attendance_mode === 'online' ? 'نوع برگزاری: آنلاین' : order.place_name ? `مکان: ${String(order.place_name).slice(0, 120)}` : '',
      order.place_address ? `نشانی: ${String(order.place_address).slice(0, 160)}` : '',
    ].filter(Boolean).join('\n'), `${price}\nمبلغ کل مورد انتظار: ${money(orderAmount(order))} تومان`);
    await store.enqueue(type === 'photo' ? 'sendPhoto' : 'sendDocument', { chat_id: env.VERIFICATION_CHAT, [type]: order.receipt_file_id, caption: receiptCaption.slice(0, 1000), reply_markup: { inline_keyboard: [[{ text: 'تأیید پرداخت', callback_data: `r:${order.id}:y` }, { text: 'رد درخواست', callback_data: `r:${order.id}:n` }]] } }, `receipt:${order.id}:${order.receipt_file_id}`);
    await send('📨 رسید شما برای بررسی فرستاده شد.\n\nنتیجه را همین‌جا به شما اطلاع می‌دهیم.', MENU);
    if (state?.step === 'payment_receipt' && state.data.order_id === orderId) {
      await store.setState(from.id, 'idle', { last_update_id: update.update_id });
    }
  };
  try {
    if (callback) {
      const data = String(callback.data || '');
      if (data.startsWith('r:')) {
        if (!isAdmin || String(chat.id) !== String(env.VERIFICATION_CHAT)) return answer('اجازه بررسی پرداخت ندارید');
        const parts = data.split(':');
        if (parts.length !== 3 || !['y', 'n'].includes(parts[2]) || !/^[\da-f-]{36}$/i.test(parts[1])) return answer('درخواست نامعتبر است');
        const order = await store.reviewOrder(parts[1], parts[2] === 'y', from.id);
        await notifyOrder(order, env, store);
        await store.enqueue('editMessageReplyMarkup', { chat_id: chat.id, message_id: callback.message.message_id, reply_markup: { inline_keyboard: [] } }, `${updateKey}:reviewed`);
        return answer(parts[2] === 'y' ? '✅ پرداخت تأیید شد' : 'درخواست رد شد');
      }
      if (chat.type !== 'private') return answer('این گزینه از گفت‌وگوی خصوصی ربات در دسترس است');
      if (data.startsWith('tm:')) { await team.callback(data); return answer(); }
      const register = /^register:(\d{1,15})$/.exec(data);
      if (register) { await selectEvent(register[1], { begin: true }); return answer(); }
      const notFum = /^fum:no:(\d{1,15})$/.exec(data);
      if (notFum) {
        const state = await store.getState(from.id);
        const current = stateData(state);
        if (String(current.last_update_id) !== notFum[1] || !['signup:student_number', 'fum_student_number'].includes(state?.step)) {
          return answer('این انتخاب دیگر فعال نیست');
        }
        if (state.step === 'signup:student_number') {
          await signupStep('student_number', 'not_fum', current, true);
        } else {
          await store.upsertUser({ id: from.id, profile: { is_fum_student: false } });
          await store.enqueue('editMessageReplyMarkup', { chat_id: chat.id, message_id: callback.message.message_id, reply_markup: { inline_keyboard: [] } }, `${updateKey}:student_choice`);
          if (current.event_id) await selectEvent(current.event_id, { afterSignup: true });
          else await transition('idle', {}, 'وضعیت دانشجویی فردوسی در حساب شما به «خیر» تغییر کرد.', MENU);
        }
        return answer('پاسخ «خیر» ثبت شد');
      }
      const tariff = /^tariff:([yn]):(\d{1,15})$/.exec(data);
      if (tariff) {
        const state = await store.getState(from.id);
        const current = stateData(state), eventId = Number(tariff[2]);
        if (state?.step !== 'choose_event_tariff' || current.event_id !== eventId) return answer('این انتخاب دیگر فعال نیست');
        const event = await store.getEvent(eventId);
        if (!event?.registration_open || event.pricing_mode !== 'differentiated') {
          await selectEvent(eventId, { afterSignup: true });
        } else if (tariff[1] === 'y') {
          if (event.fum_student_entrance_year) await promptFumEntranceYear(event, true);
          else await promptFumStudentNumber(eventId, true);
        } else {
          await store.upsertUser({ id: from.id, profile: { is_fum_student: false } });
          await selectEvent(eventId, { afterSignup: true });
        }
        return answer();
      }
      const supportOrder = /^sp:o:([a-zA-Z0-9-]{1,50})$/.exec(data);
      if (supportOrder) {
        const order = await store.getSupportOrder(supportOrder[1], from.id);
        if (!order) return answer('سفارش برای پیگیری در دسترس نیست');
        if (order.ticket_id) {
          const ticket = await store.getSupportTicket(order.ticket_id, from.id);
          if (!ticket) return answer('تیکت در دسترس نیست');
          await showSupportTicket(ticket, 0);
        } else await beginSupport(order.id, order.event_name, Boolean(order.team_registration));
        return answer();
      }
      const supportPage = /^sp:p:(\d{1,6})$/.exec(data);
      if (supportPage) { await showSupportTickets(Number(supportPage[1])); return answer(); }
      const supportView = /^sp:(v|r):(\d{1,15})(?::(\d{1,6}))?$/.exec(data);
      if (supportView) {
        const ticket = await store.getSupportTicket(supportView[2], from.id);
        if (!ticket) return answer('تیکت در دسترس نیست');
        if (supportView[1] === 'r') await beginSupport(ticket.order_id, ticket.event_name, Boolean(ticket.team_registration));
        else await showSupportTicket(ticket, Number(supportView[3] || 0));
        return answer();
      }
      const question = /^eq:(\d{1,16})$/.exec(data);
      if (question) {
        const eventId = positive(question[1]);
        const access = await store.getEventQuestionAccess(eventId, from.id);
        if (!access) return answer('ارسال سؤال بسته است یا ثبت‌نام شما در این رویداد تأیید نشده است');
        if (access.remaining <= 0) return answer('به سقف تعداد سؤال‌های این رویداد رسیده‌اید');
        const state = await store.getState(from.id);
        const previous = stateData(state);
        const resume = state?.step === 'event_question' ? previous.resume
          : state ? { step: state.step, data: previous } : null;
        await transition('event_question', { event_id: eventId, resume }, paragraphs(
          `💬 پرسش از مهمان «${access.name}»`,
          'سؤال خود را در یک پیام متنی تا ۱۰۰۰ نویسه بفرستید.',
          `تعداد سؤال‌های باقی‌مانده: ${money(access.remaining)}\nبرای انصراف، /cancel را بفرستید.`,
        ));
        return answer();
      }
      const eventLinkAction = /^(el|elp):(\d{1,16})$/.exec(data);
      if (eventLinkAction) {
        if (!isAdmin) return answer('دریافت لینک فقط برای مدیر رویداد فعال است');
        if (eventLinkAction[1] === 'elp') await showEventLinks(Number(eventLinkAction[2]));
        else await sendEventLink(eventLinkAction[2]);
        return answer();
      }
      if (/^(le|ls):\d{1,6}$/.test(data)) {
        const [kind, offset] = data.split(':');
        if (kind === 'le') await showEvents(Number(offset));
        else await showOrders(Number(offset));
        return answer();
      }
      if (data.startsWith('e:')) {
        await selectEvent(data.slice(2));
        return answer();
      }
      if (data.startsWith('o:')) {
        const order = await store.getOrder(data.slice(2));
        if (!order || String(order.user_id) !== String(from.id)) return answer('سفارش پیدا نشد');
        if (order.status === 'approved') await notifyOrder(order, env, store, `${updateKey}:view`);
        else {
          const buttons = [];
          if (order.team_registration) buttons.push([{ text: 'مدیریت اعضای تیم', callback_data: `tm:manage:${order.id}` }]);
          if (order.status === 'reserved') buttons.push([{ text: 'ارسال رسید', callback_data: `p:${order.id}` }]);
          if (['reserved', 'pending'].includes(order.status)) buttons.push([{ text: 'لغو سفارش', callback_data: `c:${order.id}` }]);
          if (order.status === 'expired' && order.unit_price > 0) buttons.push([{ text: 'پیگیری پرداخت', callback_data: `sp:o:${order.id}` }]);
          await send(orderText(order), buttons.length ? { inline_keyboard: buttons } : MENU);
        }
        return answer();
      }
      if (data.startsWith('c:')) {
        const order = await store.cancelOrder(data.slice(2), from.id);
        await send(paragraphs('سفارش لغو شد.', orderText(order)), MENU);
        const state = await store.getState(from.id);
        if (state?.data.order_id === order.id) await store.clearState(from.id);
        return answer();
      }
      if (data.startsWith('rq:')) {
        const confirmation = /^rq:([yn]):([a-f0-9]{12})$/.exec(data);
        if (!confirmation) return answer('درخواست تأیید نامعتبر است');
        const state = await store.getState(from.id);
        const current = stateData(state);
        if (current.last_update_id === update.update_id) return answer();
        if (state?.step !== 'reserve_confirm') return answer('این خلاصه سفارش دیگر فعال نیست');
        if (current.quote_nonce !== confirmation[2]) return answer('این خلاصه سفارش دیگر فعال نیست');
        if (confirmation[1] === 'n') {
          await store.setState(from.id, 'idle', { last_update_id: update.update_id });
          await send('از ثبت این سفارش انصراف دادید.', MENU);
          return answer('سفارش لغو شد');
        }
        let result;
        try {
          result = await store.reserve(from.id, current.event_id, current.quantity, `${updateKey}:reserve`, current, configuredStudentNumberLength(env.FUM_STUDENT_NUMBER_LENGTH));
        } catch (error) {
          if (error.code === 'PENDING_RESERVATION_LIMIT') env.RECORD_QUEUE_EVENT?.('reservation_limit');
          if (error.code === 'EVENT_INACTIVE') {
            await transition('idle', {}, `ℹ️ ${error.message}`, MENU);
            return answer('ثبت‌نام این رویداد بسته شده است');
          }
          if (error.code === 'PRICE_CHANGED' || error.code === 'FORM_CHANGED') {
            await answer('مبلغ تغییر کرده است');
            await store.setState(from.id, 'idle', { last_update_id: update.update_id });
            return selectEvent(current.event_id);
          }
          if (['STUDENT_PROFILE_INCOMPLETE', 'ENTRANCE_YEAR_REQUIRED'].includes(error.code)) {
            await answer('اطلاعات حساب را تکمیل کنید');
            return selectEvent(current.event_id, { afterSignup: true });
          }
          throw error;
        }
        await completeReservation(result, current.event_id);
        return answer('سفارش ثبت شد');
      }
      if (data.startsWith('p:')) {
        const order = await store.getOrder(data.slice(2));
        if (!order || String(order.user_id) !== String(from.id) || order.status !== 'reserved' || order.expires_at <= Math.floor(Date.now() / 1000)) return answer('این سفارش قابل پرداخت نیست');
        const event = await store.getEvent(order.event_id);
        await requestPaymentReceipt(order, event, !order.team_registration && await team.teams.needsReceiptPrompt(from.id));
        return answer();
      }
      if (data.startsWith('s:')) {
        const state = await store.getState(from.id);
        const current = stateData(state);
        if (current.last_update_id === update.update_id) return answer();
        if (!state || !String(state.step).startsWith('signup:')) return answer('این مرحله دیگر فعال نیست');
        await signupStep(state.step.slice(7), data.slice(2), current, true);
        return answer();
      }
      return answer('این دکمه دیگر معتبر نیست');
    }

    if (/^\/chatid(?:@[a-z\d_]+)?\s*$/i.test(String(message?.text || '').trim())) return send(`شناسهٔ این گفت‌وگو: ${chat.id}`);
    if (chat.type !== 'private') {
      if (/^\/finance(?:@[a-z\d_]+)?(?:\s|$)/i.test(String(message?.text || '').trim())) {
        return send('این دستور را در گفت‌وگوی خصوصی با ربات بفرستید.');
      }
      return;
    }
    const rawText = String(message.text || '').trim();
    const aliases = { 'رویدادها': '/available_events', 'بلیت‌های من': '/my_tickets', 'تیکت‌های من': '/my_support', 'حساب من': '/get_account', 'راهنما': '/help' };
    const text = aliases[rawText] || rawText;
    const match = /^\/([a-z_]+)(?:@[a-z\d_]+)?(?:\s+([\s\S]*))?$/i.exec(text);
    if (!match) {
      const state = await store.getState(from.id);
      const attachment = message.document || message.photo?.length;
      const reply = message.reply_to_message;
      if (attachment && Number.isSafeInteger(reply?.message_id)) {
        const target = await team.teams.promptTarget(from.id, reply.message_id);
        if (target?.kind === 'team') return await team.document(target, reply.message_id, message.document);
        if (target?.kind === 'receipt') return await receivePayment(target.id, state);
        if (reply.from?.is_bot && (reply.text?.startsWith('📎 مستندات تیم') || reply.text?.includes('در پاسخ به همین پیام، عکس یا فایل PDF رسید را بفرستید.')))
          return send('این درخواست فایل دیگر فعال نیست. از کارت رویداد یا سفارش خود ادامه دهید.');
      }
      if (state) {
        const data = stateData(state);
        if (data.last_update_id === update.update_id) return;
        if(state.step==='application_description'){
          if(!rawText||rawText.length>2000)return send('شرح پرونده را در یک پیام متنی حداکثر ۲۰۰۰ نویسه‌ای بفرستید.');
          return transition('application_document',{event_id:data.event_id,description:rawText},'یک PDF حداکثر ۱۰ مگابایتی بفرستید یا «بدون فایل» را تایپ کنید.');
        }
        if(state.step==='application_document'){
          const file=message.document;
          if(rawText!=='بدون فایل' && (!file||file.mime_type!=='application/pdf'||!Number.isSafeInteger(file.file_size)||file.file_size<=0||file.file_size>10*1024*1024||!file.file_id))return send('فایل PDF معتبر تا ده مگابایت یا «بدون فایل» بفرستید.');
          const row=await store.submitApplication(data.event_id,from.id,data.description,file?.file_id,updateKey+':application');
          return transition('idle',{},'پرونده شماره '+row.id+' ثبت شده است. وضعیت از /applications قابل دریافت است.',MENU);
        }
        if (state.step === 'support_message') {
          const photo = message.photo?.at(-1);
          const document = message.document;
          const file = photo || document;
          if ((document && !['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(document.mime_type)) || (file?.file_size || 0) > 10 * 1024 * 1024) {
            return send('رسید را به‌صورت عکس یا PDF تا ۱۰ مگابایت بفرستید.');
          }
          const description = String(message.text || message.caption || '').trim();
          if ((!description && !file?.file_id) || description.length > 1000) return send('یک پیام متنی تا ۱۰۰۰ نویسه، عکس یا PDF بفرستید.');
          const id = await store.submitSupportMessage(data.order_id, from.id, {
            text: description, fileId: file?.file_id, requestKey: `${updateKey}:support`,
          });
          return transition(data.resume?.step || 'idle', data.resume?.data || {}, `✅ پیام شما در تیکت #${id} ثبت شد. پاسخ را همین‌جا می‌گیرید.`,
            { inline_keyboard: [[{ text: 'مشاهده تیکت', callback_data: `sp:v:${id}:0` }]] });
        }
        if (state.step === 'event_question') {
          if (!rawText || rawText.length > 1000) return send('سؤال را در یک پیام متنی حداکثر ۱۰۰۰ نویسه‌ای بفرستید.');
          try {
            await store.submitEventQuestion(data.event_id, from.id, rawText, `${updateKey}:event-question`);
          } catch (error) {
            if (!['QUESTION_UNAVAILABLE', 'QUESTION_LIMIT'].includes(error.code)) throw error;
            return finishQuestion(data, `ℹ️ ${error.message}`);
          }
          return finishQuestion(data, '✅ سؤالت ثبت شد. تیم برگزارکننده آن را بررسی می‌کند.');
        }
        if (String(state.step).startsWith('signup:')) return await signupStep(state.step.slice(7), text, data, false);
        if (state.step === 'fum_student_number') return await saveFumStudentNumber(text, data);
        if (state.step === 'fum_entrance_year') return await saveFumEntranceYear(text, data);
        if (state.step === 'choose_event_tariff') return send('تعرفه را از دکمه‌های زیر پیام انتخاب کنید.');
        if (['team_name', 'team_members', 'team_add'].includes(state.step)) {
          if (!rawText) return send('نام را به‌صورت پیام متنی بفرستید.');
          return await team.text(state.step, data, rawText);
        }
        if(state.step==='registration_form') {
          const form=await store.getRegistrationForm(data.event_id);
          if(form.revision!==data.revision) return selectEvent(data.event_id);
          const field=form.fields[data.answers.length];
          if(!field)return selectEvent(data.event_id);
          const answer=store.validateRegistrationAnswer(field,!field.required&&text==='-'?'':text);
          const answers=[...data.answers,answer];
          const next=form.fields[answers.length];
          if(next)return transition('registration_form',{...data,answers},next.label+(next.type==='yesno'?' (بله یا خیر)':'')+(!next.required?' · برای رد کردن «-» بفرستید.':''));
          return transition('reserve_quantity',{event_id:data.event_id,registration_form:{revision:form.revision,answers}},'تعداد بلیت مورد نظر را وارد کنید.');
        }
        if (state.step === 'reserve_quantity') {
          const quote = await store.quoteOrder(from.id, data.event_id, positive(text), configuredStudentNumberLength(env.FUM_STUDENT_NUMBER_LENGTH));
          const quoteNonce = crypto.randomUUID().replaceAll('-', '').slice(0, 12);
          await send(paragraphs(
            '🧾 خلاصهٔ سفارش',
            `گروه تعرفه: ${pricingGroupLabel(quote.pricing_group, { entranceYear: quote.fum_student_entrance_year })}\nقیمت هر بلیت: ${money(quote.unit_price)} تومان\nتعداد بلیت: ${quote.quantity}\nمبلغ کل: ${money(quote.total_price)} تومان`,
            quote.pricing_group === 'fum_student' && STUDENT_RATE_NOTE,
            'اگر اطلاعات سفارش درست است، «تأیید و رزرو» را بزنید.',
          ), { inline_keyboard: [[{ text: 'تأیید و رزرو', callback_data: `rq:y:${quoteNonce}` }, { text: 'انصراف', callback_data: `rq:n:${quoteNonce}` }]] });
          await store.setState(from.id, 'reserve_confirm', { ...quote, registration_form:data.registration_form, quote_nonce: quoteNonce, last_update_id: update.update_id });
          return;
        }
        if (state.step === 'reserve_confirm') {
          return send('برای ادامه، در پیام خلاصهٔ سفارش «تأیید و رزرو» یا «انصراف» را بزنید.');
        }
        if (state.step === 'payment_receipt') {
          if (attachment && await team.teams.needsReceiptPrompt(from.id)) {
            const order = await store.getOrder(data.order_id);
            if (!order || order.user_id !== from.id || order.status !== 'reserved' || order.expires_at * 1000 <= Date.now()) {
              return send('برای ارسال رسید، سفارش معتبر را از «بلیت‌های من» باز کنید.');
            }
            return await requestPaymentReceipt(order, await store.getEvent(order.event_id), true);
          }
          return await receivePayment(data.order_id, state);
        }
      }
      return send('برای ادامه، یکی از دکمه‌های منو را بزنید.\nاگر راهنما لازم دارید، /help را بفرستید.', MENU);
    }

    const command = match[1].toLowerCase();
    const arg = (match[2] || '').trim();
    if (command === 'start') {
      if(/^web_\d+$/.test(arg)){
        if(chat.type!=='private')return send('لینک ورود وب را در گفت‌وگوی خصوصی دریافت کنید.');
        const eventId=Number(arg.slice(4));
        const publication=await store.getEventPublication(eventId);
        const event=await store.getEvent(eventId);
        if(!publication?.published||!event?.registration_open||event.team_registration)return send('ثبت‌نام وب این رویداد در دسترس نیست.');
        const account=await store.getUser(from.id);
        if(!account?.phone)return send('ابتدا با /add_account حساب و شماره تماس را تکمیل کنید، سپس دوباره لینک ثبت‌نام وب را باز کنید.');
        const token=await createWebRegistrationCode(store.db,from.id,eventId);
        return send('لینک اختصاصی ثبت‌نام وب (پنج دقیقه اعتبار دارد).',{inline_keyboard:[[{text:'ورود به ثبت‌نام وب',url:link(env,'/event-web.html?event='+publication.slug+'#login='+token)}]]});
      }
      const eventId = arg.startsWith(EVENT_LINK_PREFIX) ? arg.slice(EVENT_LINK_PREFIX.length) : '';
      if (/^\d+$/.test(eventId)) return await selectEvent(eventId);
      if (arg.startsWith(EVENT_LINK_PREFIX)) return send('⚠️ لینک ثبت‌نام رویداد معتبر نیست.\n\nمی‌توانید رویدادهای فعال را از منوی «رویدادها» ببینید.', MENU);
      if (arg === 'availableEvents') return showEvents();
      return send(`👋 به ربات ${association||DEFAULT_ASSOCIATION_NAME} خوش آمدید!\n\nبرای دیدن برنامه‌ها، «رویدادها» را بزنید. اگر هنوز حساب ندارید، با /add_account حساب بسازید.\n\nبلیت‌های صادرشده را در «بلیت‌های من» پیدا می‌کنید.`, MENU);
    }
    if (command === 'id') return send(`شناسهٔ تلگرام شما: ${from.id}`);
    if(command==='apply'){
      if(chat.type!=='private'||!/^\d+$/.test(arg))return send('دستور /apply را با شناسه رویداد در گفت‌وگوی خصوصی بفرستید.');
      if(!await needAccount())return;
      const call=await store.getEventCall(Number(arg));
      if(!call?.enabled||call.closes_at<=Date.now()/1000||!await store.getEventSummary(Number(arg)))return send('فراخوان در دسترس نیست.');
      return transition('application_description',{event_id:Number(arg)},call.prompt+'\nشرح پرونده خود را بفرستید.');
    }
    if(command==='applications'){
      if(chat.type!=='private')return send('وضعیت پرونده را در گفت‌وگوی خصوصی مشاهده کنید.');
      const rows=await store.userApplications(from.id);
      return send(rows.length?rows.map(row=>row.name+' · '+({submitted:'در انتظار بررسی',accepted:'پذیرفته شد',rejected:'رد شد'}[row.status])+(row.review_note?' · '+row.review_note:'')).join('\n'):'پرونده‌ای ثبت نشده است.');
    }
    if (command === 'waitlist' || command === 'unwaitlist') {
      if(chat.type!=='private'||!/^\d+(?:\s+\d+)?$/.test(arg))return send('دستور را همراه شناسهٔ رویداد و تعداد نفرات در گفت‌وگوی خصوصی بفرستید.');
      const [eventId,quantity='1']=arg.split(/\s+/);
      if(command==='unwaitlist'){await store.leaveWaitlist(Number(eventId),from.id);return send('از فهرست انتظار خارج شدید.');}
      const result=await store.joinWaitlist(Number(eventId),from.id,Number(quantity),Boolean(env.VERIFICATION_CHAT));
      return send(result.joined?'در فهرست انتظار ثبت شدید.':'فهرست انتظار برای این رویداد یا حساب در دسترس نیست.');
    }
    if (command === 'certificates') {
      if(chat.type!=='private') return send('گواهی‌ها را در گفت‌وگوی خصوصی دریافت کنید.');
      const rows=await store.listUserCertificates(from.id);
      return send(rows.length?'گواهی‌های حضور شما':'گواهی حضور صادر نشده است.',rows.length?{inline_keyboard:rows.map(row=>[{text:row.event_name.slice(0,60),url:link(env,'/certificate/'+row.token)}])}:undefined);
    }
    if (command === 'remind' || command === 'unremind') {
      if (chat.type !== 'private' || !/^\d+$/.test(arg)) return send('در گفت‌وگوی خصوصی، شناسهٔ رویداد را بعد از دستور وارد کنید.');
      const enabled=command==='remind';
      const ok=await store.setEventReminder(Number(arg),from.id,enabled);
      return send(ok?(enabled?'یادآوری فعال شد.':'یادآوری لغو شد.'):'برای یادآوری باید ثبت‌نام تأییدشده داشته باشید.');
    }
    if (command === 'help') {
      const events = commandGuide('🎫 رویدادها و بلیت‌ها', [
        ['رویدادهای فعال', '/available_events'],
        ['سفارش‌ها و بلیت‌های من', '/my_tickets'],
        ['پیگیری تیکت‌های پشتیبانی', '/my_support'],
      ]);
      const account = commandGuide('👤 حساب کاربری', [
        ['ساخت حساب', '/add_account'],
        ['اطلاعات حساب', '/get_account'],
        ...(association?[]:[['تکمیل شمارهٔ دانشجویی فردوسی', '/complete_student_info']]),
        ['حذف حساب', '/delete_account'],
      ]);
      const other = commandGuide('سایر دستورها', [
        ['توقف مرحلهٔ جاری', '/cancel'],
        ['شناسهٔ گفت‌وگو', '/chatid'],
      ]);
      const staff = isAdmin ? commandGuide('🔐 مدیریت', [
        ['پنل مدیریت', '/admin'],
        ...(String(env.FINANCE_ENABLED || '') === '1' ? [['پنل امور مالی', '/finance']] : []),
        ['راهنمای مدیر', '/admin_help'],
        ['گرفتن لینک ثبت‌نام رویداد', '/event_link'],
      ]) : isChecker ? commandGuide('پذیرش', [
        ['پنل پذیرش', '/admin'],
        ['راهنمای پذیرش', '/checkin_help'],
      ]) : eventStaff ? commandGuide('تیم رویداد', [['پنل رویدادهای واگذارشده', '/admin']]) : '';
      return send(paragraphs('📖 راهنمای ربات انجمن', events, account, other, staff), MENU);
    }
    if (command === 'cancel') {
      const state = await store.getState(from.id);
      if (state?.step === 'event_question') return finishQuestion(stateData(state), 'ارسال سؤال لغو شد.');
      if (state?.step === 'support_message') {
        const { resume } = stateData(state);
        return transition(resume?.step || 'idle', resume?.data || {}, 'ارسال پیام پشتیبانی لغو شد.', MENU);
      }
      await send('مرحلهٔ فعلی متوقف شد.\n\nبرای لغو یک رزرو، از «بلیت‌های من» وارد سفارش شوید.', MENU);
      await store.clearState(from.id);
      return;
    }
    if (command === 'add_account') {
      const user = await store.getUser(from.id);
      if (user?.phone) return send('👤 از قبل حساب دارید.\n\nبرای دیدن اطلاعات، /get_account را بفرستید.');
      return startSignup();
    }
    if (command === 'get_account') {
      const user = await needAccount();
      if (user) return send(`👤 حساب من\n${userText(user)}`, MENU);
      return;
    }
    if (command === 'complete_student_info') {
      if(association)return send(UNKNOWN_COMMAND,MENU);
      const user = await needAccount();
      if (!user) return;
      if (!isFumStudent(user.profile)) return send('ℹ️ در حساب شما وضعیت دانشجویی فردوسی ثبت نشده است. برای رویدادهای دارای تعرفهٔ دانشجویی، قیمت عمومی برای شما اعمال می‌شود.', MENU);
      return promptFumStudentNumber();
    }
    if (command === 'delete_account') {
      const user = await store.getUser(from.id);
      if (!user) return send('حسابی برای شما ثبت نشده است.');
      if (arg !== 'confirm') return send('⚠️ حذف حساب\n\nبا حذف حساب، اطلاعات پروفایل پاک می‌شود. سوابق ضروری سفارش‌ها طبق سیاست نگهداری سامانه باقی می‌ماند.\n\nبرای تأیید، دستور زیر را بفرستید.\n/delete_account confirm');
      await store.deleteUser(from.id);
      await store.clearState(from.id);
      return send('اطلاعات حساب شما حذف شد.', MENU);
    }
    if (command === 'available_events') return showEvents();
    if (['my_tickets', 'my_orders'].includes(command)) return showOrders();
    if (command === 'my_support') return showSupportTickets();
    if (command === 'admin') return panel();
    if (command === 'finance') return financePanel();
    if (command === 'promote_me') return send('🔒 مالک ربات دسترسی مدیر را تعیین می‌کند.');
    if (!isChecker) return send(UNKNOWN_COMMAND);
    if (command === 'admin_help') {
      if (!isAdmin) return send(UNKNOWN_COMMAND);
      return send(paragraphs('📖 راهنمای مدیر سامانه', commandGuide('مدیریت رویداد', [
        ['پنل مدیریت', '/admin'],
        ...(String(env.FINANCE_ENABLED || '') === '1' ? [['پنل امور مالی', '/finance']] : []),
        ['گرفتن لینک ثبت‌نام با انتخاب رویداد از فهرست', '/event_link'],
        ['گرفتن لینک ثبت‌نام با شناسهٔ رویداد', '/event_link EVENT_ID'],
        ['فهرست رویدادها', '/get_events'],
        ['فهرست مکان‌ها', '/get_places'],
        ['راهنمای افزودن مکان', '/add_place'],
        ['راهنمای افزودن رویداد', '/add_event'],
      ]), commandGuide('پذیرش و گزارش‌ها', [
        ['بررسی بلیت', '/get_ticket CODE'],
        ['ثبت ورود', '/attend_ticket CODE'],
        ['گزارش ظرفیت', '/count_tickets'],
        ['خروجی کاربران', '/export_users'],
        ['خروجی بلیت‌های رویداد', '/export_tickets EVENT_ID'],
      ]), commandGuide('اطلاع‌رسانی', [
        ['ارسال پیام همگانی', '/message_all'],
        ['ارسال پیام به شرکت‌کنندگان رویداد', '/message_event'],
      ])));
    }
    if (command === 'checkin_help') return send(commandGuide('📖 راهنمای پذیرش', [
      ['پنل پذیرش', '/admin'],
      ['بررسی بلیت', '/get_ticket CODE'],
      ['ثبت ورود', '/attend_ticket CODE'],
    ]));
    if (command === 'get_ticket') {
      const ticket = await store.getTicket(arg);
      if (!ticket) return send('بلیت پیدا نشد. کد پذیرش را بررسی کنید.');
      const status = ticket.status || ticket.order_status;
      return send(paragraphs(
        `🎫 بلیت «${ticket.event_name || ticket.event_id || ''}»`,
        `کد پذیرش: ${shortTicketCode(ticket.checkin_code)}\nصاحب بلیت: ${displayName(ticket)}`,
        `وضعیت بلیت: ${STATUS[status] || status || ''}\nورود: ${ticket.checked_in_at ? 'ثبت شده' : 'ثبت نشده'}`,
      ));
    }
    if (command === 'attend_ticket') {
      const ticket = await store.checkIn(arg, from.id);
      const status = ticket.already_checked_in ? 'ورود این بلیت قبلاً ثبت شده است.' : '✅ ورود ثبت شد.';
      const attendee = displayName(ticket);
      return send(paragraphs(status, [ticket.event_name, attendee].filter(Boolean).join('\n')));
    }
    if (!isAdmin) return send('🔒 این بخش فقط برای مدیران رویداد در دسترس است.');
    if (command === 'promote' || command === 'demote') {
      if (role !== 'owner') return send('🔒 فقط مالک ربات می‌تواند دسترسی مدیران را تغییر دهد.');
      const [id, requestedRole = 'admin'] = arg.split(/\s+/);
      const target = positive(id);
      if (ownerIds(env).includes(String(target))) return send('دسترسی مالک از طریق تنظیمات سرور تعیین می‌شود.');
      if (command === 'promote') {
        if (!['admin', 'checkin'].includes(requestedRole)) return send('نقش را با admin برای مدیر یا checkin برای پذیرش مشخص کنید.');
        await store.setAdmin(target, requestedRole);
      } else await store.removeAdmin(target);
      await store.audit(from.id, command, String(target), { role: requestedRole });
      return send('✅ دسترسی به‌روز شد.');
    }
    if (command === 'get_user') {
      const user = await store.getUser(positive(arg));
      return send(user ? paragraphs('👤 اطلاعات حساب', userText(user)) : 'کاربر پیدا نشد.');
    }
    if (command === 'delete_user') {
      const target = positive(arg);
      await store.deleteUser(target);
      await store.audit(from.id, 'delete_user', String(target), {});
      return send('اطلاعات شخصی کاربر حذف شد.');
    }
    if (command === 'get_places') {
      const places = await store.listPlaces();
      return send(places.length ? paragraphs('📍 مکان‌های ثبت‌شده', places.map(p => `#${p.id} · ${p.name} · ظرفیت ${p.capacity}`).join('\n')) : 'هنوز مکانی ثبت نشده است.');
    }
    if (command === 'get_place') {
      const place = (await store.listPlaces()).find(p => Number(p.id) === positive(arg));
      return send(place ? paragraphs(`📍 ${place.name}`, place.address, `شناسه: ${place.id}\nظرفیت: ${place.capacity}`) : 'مکان پیدا نشد.');
    }
    if (command === 'add_place') {
      const parts = arg.split(/\r?\n\s*-\s*\r?\n/).map(x => x.trim());
      if (parts.length !== 3) return send('📍 ثبت مکان\n\nاطلاعات را با همین قالب بفرستید.\n\n/add_place\nنام مکان\n-\nنشانی\n-\nظرفیت');
      const place = await store.savePlace({ name: name(parts[0]), address: parts[1], capacity: positive(parts[2]) });
      await store.audit(from.id, 'create_place', String(place.id), {});
      return send(`✅ مکان ثبت شد.\n\nشناسه: ${place.id}`);
    }
    if (command === 'delete_place') {
      await store.deletePlace(positive(arg));
      await store.audit(from.id, 'delete_place', arg, {});
      return send('مکان حذف شد.');
    }
    if (command === 'get_events') {
      const events = await store.listEventSummaries();
      return send(events.length ? paragraphs('📅 رویدادهای ثبت‌شده', events.map(e => `#${e.id} · ${e.name} · ${e.active ? 'فعال' : 'غیرفعال'}`).join('\n')) : 'هنوز رویدادی ثبت نشده است.');
    }
    if (command === 'event_link') {
      if (!arg) return showEventLinks();
      return await sendEventLink(arg);
    }
    if (command === 'get_event') {
      const event = await store.getEvent(positive(arg));
      return send(event ? eventText(event, { forAdmin: true }) : 'رویداد پیدا نشد.');
    }
    if (command === 'add_event') {
      const parts = arg.split(/\r?\n\s*-\s*\r?\n/).map(x => x.trim());
      if (![5, 8].includes(parts.length)) return send('📅 ثبت رویداد\n\nبرای رویداد رایگان، پنج بخش اول را بفرستید.\n\n/add_event\nنام رویداد\n-\nتوضیحات\n-\nپرداخت دارد؟ (بله یا خیر)\n-\nسقف بلیت هر نفر\n-\nشناسهٔ مکان یا «آنلاین | ظرفیت | لینک جلسه»\n-\nقیمت هر بلیت به تومان\n-\nراهنمای پرداخت\n-\nتاریخ و زمان رویداد');
      const paid = yes(parts[2]);
      if (paid && parts.length !== 8) return send('برای رویداد دارای هزینه، قیمت بلیت، راهنمای پرداخت و زمان را هم وارد کنید.');
      let venue;
      if (parts[4].startsWith('آنلاین')) {
        const online = /^آنلاین\s*\|\s*([^|]+?)(?:\s*\|\s*(.+))?$/.exec(parts[4]);
        if (!online) return send('برای رویداد آنلاین، «آنلاین | ظرفیت» یا «آنلاین | ظرفیت | لینک جلسه» را در بخش مکان بفرستید.');
        venue = { attendance_mode: 'online', capacity: positive(online[1].trim()), meeting_url: online[2] || '' };
      } else {
        const placeId = positive(parts[4]);
        const place = (await store.listPlaces()).find(p => Number(p.id) === placeId);
        if (!place) return send('مکان پیدا نشد. شناسهٔ مکان را بررسی کنید.');
        venue = { place_id: placeId, capacity: place.capacity };
      }
      const event = await store.saveEvent({ name: name(parts[0]), description: parts[1], is_paid: paid, max_per_user: positive(parts[3]),
        ...venue, price: paid ? positive(parts[5]) : 0, payment_instructions: parts[6] || '', starts_at: parts[7] || '', active: 1 });
      await store.audit(from.id, 'create_event', String(event.id), {});
      return send(paragraphs('✅ رویداد ثبت شد.', eventText(event, { forAdmin: true }), `برای گرفتن لینک ثبت‌نام، /event_link ${event.id} را بفرستید.`));
    }
    if (command === 'activate_event' || command === 'deactivate_event') {
      const event = await store.getEvent(positive(arg));
      if (!event || event.archived) return send('رویداد پیدا نشد.');
      await store.saveEvent({ ...event, active: command === 'activate_event' ? 1 : 0 }, event.id);
      await store.audit(from.id, command, String(event.id), {});
      return send(command === 'activate_event' ? '✅ ثبت‌نام رویداد باز شد.' : 'ثبت‌نام رویداد بسته شد.');
    }
    if (command === 'delete_event') {
      await store.deleteEvent(positive(arg));
      await store.audit(from.id, 'archive_event', arg, {});
      return send('رویداد بایگانی شد. سوابق آن در سامانه باقی می‌ماند.');
    }
    if (command === 'export_users') {
      const users = await collectPages(opts => store.listUsers(opts));
      await store.enqueue('sendDocument', { chat_id: chat.id, filename: 'users.csv', _documentText: csv(users, [['id', 'شناسه'], ['first_name', 'نام'], ['last_name', 'نام خانوادگی'], ['phone', 'شماره'], [u => JSON.stringify(profileOf(u)), 'اطلاعات تحصیلی'], [displayName, 'نام کامل']]) }, `${updateKey}:csv`);
      return send(`📎 فایل ${money(users.length)} کاربر آماده است.\nهر فایل حداکثر هزار ردیف دارد.`, undefined, 'export_info');
    }
    if (['export_tickets', 'preview_tickets'].includes(command)) {
      const eventId = positive(arg);
      const tickets = await collectPages(opts => store.listTickets({ ...opts, eventId }));
      if (command === 'preview_tickets') return send(tickets.length ? paragraphs('🎫 پیش‌نمایش بلیت‌ها', tickets.slice(0, 50).map(t => `${shortTicketCode(t.checkin_code)} · ${displayName(t)} · ${t.checked_in_at ? 'ورود ثبت شده' : 'ورود ثبت نشده'}`).join('\n')) : 'بلیت پیدا نشد.');
      await store.enqueue('sendDocument', { chat_id: chat.id, filename: `tickets-${eventId}.csv`, _documentText: csv(tickets, [[t => shortTicketCode(t.checkin_code), 'کد پذیرش'], ['legacy_code', 'کد قدیمی'], ['event_name', 'رویداد'], ['first_name', 'نام'], ['last_name', 'نام خانوادگی'], ['user_id', 'شناسه کاربر'], ['order_status', 'وضعیت سفارش'], ['checked_in_at', 'زمان ورود'], [displayName, 'نام کامل']]) }, `${updateKey}:csv`);
      return send(`📎 فایل ${money(tickets.length)} بلیت آماده است.\nهر فایل حداکثر هزار ردیف دارد.`, undefined, 'export_info');
    }
    if (command === 'print_tickets') return send('🖨 چاپ بلیت‌ها\n\nبا /admin وارد پنل شوید و در بخش بلیت‌های رویداد، «چاپ» را انتخاب کنید.');
    if (command === 'backup') {
      if (!env.BACKUP_CHAT) return send('گروه پشتیبان تنظیم نشده است.');
      await store.enqueue('__backup', { actor_id: from.id }, `${updateKey}:backup`);
      return send('⏳ درخواست تهیهٔ نسخهٔ پشتیبان در صف است.');
    }
    if (command === 'count_tickets' || command === 'database_storage') {
      const stats = await store.stats();
      const events = await store.listEvents({ limit: 50 });
      const overview = [
        `کاربران: ${money(stats.users)}`,
        `رویدادها: ${money(stats.events)} (${money(stats.active_events)} فعال)`,
        `پرداخت‌های در انتظار بررسی: ${money(stats.pending_orders)}`,
        `بلیت‌های صادرشده: ${money(stats.tickets)}\nورودهای ثبت‌شده: ${money(stats.attended)}`,
        `درآمد: ${money(stats.revenue)} تومان`,
      ].join('\n');
      const capacity = events.map(event => `${event.name}\nظرفیت: ${money(event.capacity)} · باقی‌مانده: ${money(event.remaining)}`).join('\n\n');
      return send(paragraphs('📊 آمار سامانه', overview, capacity && paragraphs('ظرفیت رویدادها', capacity)));
    }
    if (command === 'message_all' || command === 'message_event') {
      const parts = arg.split(/\r?\n\s*-\s*\r?\n/).map(x => x.trim()).filter(Boolean);
      if (command === 'message_all' && !arg) return send('📣 ارسال پیام همگانی\n\nمتن را بعد از دستور بنویسید.\n/message_all متن پیام');
      if (command === 'message_event' && parts.length !== 2) return send('📣 پیام به شرکت‌کنندگان رویداد\n\nپیام را با این قالب بفرستید.\n\n/message_event\nشناسهٔ رویداد\n-\nمتن پیام');
      const eventId = command === 'message_event' ? positive(parts[0]) : null;
      const broadcastText = command === 'message_event' ? parts[1] : arg.replace(/^\s*-\s*\n/, '');
      if (broadcastText.length > 3500) return send('متن پیام را به حداکثر ۳۵۰۰ نویسه کوتاه کنید.');
      if (eventId && !await store.getEvent(eventId)) return send('رویداد پیدا نشد. شناسهٔ رویداد را بررسی کنید.');
      await store.enqueue('__broadcast', { text: broadcastText, event_id: eventId, actor_id: from.id }, `${updateKey}:broadcast`);
      await store.audit(from.id, 'broadcast', String(eventId || 'all'), {});
      return send('📨 پیام در صف ارسال است و به‌تدریج به دریافت‌کنندگان می‌رسد.');
    }
    if (command === 'unattend_ticket' && typeof store.undoCheckIn === 'function') {
      await store.undoCheckIn(arg, from.id);
      return send('ثبت ورود این بلیت لغو شد.');
    }
    if (command === 'delete_ticket' && typeof store.deleteTicket === 'function') {
      await store.deleteTicket(arg, from.id);
      return send('بلیت لغو شد.');
    }
    if (command === 'flush_reserves' && typeof store.flushReserves === 'function') {
      await store.flushReserves(positive(arg), from.id);
      return send('رزروهای تأییدنشده آزاد شدند.');
    }
    return send('این کار از پنل مدیریت انجام می‌شود.\n\nبرای ورود به پنل، /admin را بفرستید.');
  } catch (error) {
    // Infrastructure failures must reach the durable inbox so it can retry them.
    // Only domain failures and our Persian input-validation errors are handled here.
    const messageText = String(error?.message || '');
    const domainFailure = typeof error?.code === 'string' && !error.code.startsWith('ERR_') && /[\u0600-\u06ff]/u.test(messageText);
    const inputFailure = /^[\u0600-\u06ff]/u.test(messageText) && !/sql|sqlite|constraint|binding|internal|fetch|network|token|secret|session/i.test(messageText);
    if (!domainFailure && !inputFailure) throw error;
    if (callback) await answer('درخواست انجام نشد');
    await send(`⚠️ ${messageText}`, undefined, 'error', chat.type === 'private' ? chat.id : from.id);
  }

  async function signupStep(step, input, data, isCallback) {
    const p = { ...(data.profile || {}) };
    const d = { ...data, profile: p };
    const next = async (target, prompt, markup) => {
      if (isCallback && callback?.message?.message_id) {
        const choice = step === 'gender' ? `جنسیت: ${input === 'boy' ? 'آقا' : 'خانم'}` : step === 'fum_faculty' ? `دانشکده: ${p.fum_faculty}` : `پاسخ: ${input === 'yes' ? 'بله' : 'خیر'}`;
        await store.enqueue('editMessageText', { chat_id: chat.id, message_id: callback.message.message_id, text: `${callback.message.text || 'انتخاب شما'}\n\n✅ ${choice}`, reply_markup: { inline_keyboard: [] } }, `${updateKey}:choice`);
      }
      return transition(`signup:${target}`, d, prompt, markup);
    };
    const askYesNo = (target, prompt) => next(target, prompt, { inline_keyboard: YES_NO });
    const bool = () => {
      if (!isCallback || !['yes', 'no'].includes(input)) throw new Error('برای پاسخ، دکمهٔ «بله» یا «خیر» را بزنید.');
      return input === 'yes';
    };
    const confirm = () => next('confirm', paragraphs(
      '📝 بررسی اطلاعات حساب',
      userText({ ...d, id: from.id }),
      'اگر اطلاعات درست است، «بله» را بزنید.',
    ), { inline_keyboard: YES_NO });
    const saveAccount = async () => {
      if (d.quick_signup) p.short_registration = true;
      const names = d.full_name
        ? { full_name: d.full_name, first_name: '', last_name: '' }
        : { first_name: d.first_name, last_name: d.last_name };
      await store.upsertUser({ id: from.id, username: from.username || d.username, ...names, phone: d.phone, profile: p });
      if (d.registration_event_id) {
        await send('✅ حساب شما ساخته شد. حالا می‌توانید ثبت‌نام رویداد را ادامه دهید.', MENU, 'signup_complete');
        return selectEvent(d.registration_event_id, { afterSignup: true });
      }
      await send('✅ حساب شما آماده است.\n\nبرای دیدن برنامه‌ها، «رویدادها» را بزنید.', MENU);
      return store.setState(from.id, 'idle', { last_update_id: update.update_id });
    };
    if (step === 'full_name') {
      const fullName = isCallback ? '' : String(input || '').trim().replace(/\s+/gu, ' ');
      if (fullName.length > 160 || /\p{Cc}/u.test(fullName) || !/\p{L}.* \S*\p{L}/u.test(fullName)) {
        throw new Error(FULL_NAME_PROMPT);
      }
      d.full_name = fullName;
      return next('phone', PHONE_PROMPT, PHONE_KEYBOARD);
    }
    if (step === 'first_name') {
      if (isCallback) throw new Error('نام خود را در یک پیام متنی بفرستید.');
      d.first_name = name(input);
      return next('last_name', 'حالا نام خانوادگی‌تان را وارد کنید.');
    }
    if (step === 'last_name') {
      if (isCallback) throw new Error('نام خانوادگی را در یک پیام متنی بفرستید.');
      d.last_name = name(input);
      return next('phone', PHONE_PROMPT, PHONE_KEYBOARD);
    }
    if (step === 'phone') {
      if (isCallback || !message?.contact || message.contact.user_id !== from.id) throw new Error('برای فرستادن شمارهٔ همین حساب تلگرام، «ارسال شماره من» را بزنید.');
      d.phone = digits(message.contact.phone_number).replace(/\s/g, '');
      if (!/^\+?\d{7,15}$/.test(d.phone)) throw new Error('شماره معتبر نیست. دوباره «ارسال شماره من» را بزنید.');
      if (d.quick_signup) return saveAccount();
      await send('✅ شمارهٔ تماس ثبت شد.', { remove_keyboard: true }, 'phone_saved');
      return next('gender', 'جنسیت را از گزینه‌های زیر انتخاب کنید.', { inline_keyboard: [[{ text: 'آقا', callback_data: 's:boy' }, { text: 'خانم', callback_data: 's:girl' }]] });
    }
    if (step === 'gender') {
      if (!isCallback || !['boy', 'girl'].includes(input)) throw new Error('جنسیت را از دکمه‌های زیر پیام انتخاب کنید.');
      p.is_boy = input === 'boy';
      return askYesNo('is_fum_student', '🎓 وضعیت تحصیلی\n\nدانشجوی دانشگاه فردوسی مشهد هستید؟');
    }
    if (step === 'is_fum_student') {
      p.is_fum_student = bool();
      if (p.is_fum_student) {
        return next('student_number', STUDENT_NUMBER_PROMPT, notFumKeyboard(update.update_id));
      }
      return askYesNo('is_student', 'دانشجو هستید؟');
    }
    if (step === 'student_number') {
      if (isCallback && input === 'not_fum') {
        p.is_fum_student = false;
        // Earlier signup sessions prefilled these values before asking for the number.
        for (const field of ['is_student', 'is_mashhad_student', 'university_name', 'is_graduate_student', 'is_student_relative']) delete p[field];
        return askYesNo('is_student', 'دانشجو هستید؟');
      }
      const number = normalizeStudentNumber(input);
      const exactLength = configuredStudentNumberLength(env.FUM_STUDENT_NUMBER_LENGTH);
      if (isCallback || !isValidStudentNumber(number, exactLength)) {
        throw invalidStudentNumber(exactLength);
      }
      Object.assign(p, { student_number: number, is_student: true, is_mashhad_student: true, university_name: 'دانشگاه فردوسی مشهد', is_graduate_student: false, is_student_relative: false });
      return next('fum_faculty', 'دانشکده‌تان را از فهرست انتخاب کنید.', { inline_keyboard: FACULTIES.map((f, i) => [{ text: f, callback_data: `s:f${i}` }]) });
    }
    if (step === 'fum_faculty') {
      if (!isCallback || !/^f\d+$/.test(input) || !FACULTIES[Number(input.slice(1))]) throw new Error('دانشکده‌تان را از فهرست زیر پیام انتخاب کنید.');
      p.fum_faculty = FACULTIES[Number(input.slice(1))];
      return next('entrance_year', 'سال ورود به دانشگاه را به‌صورت چهار رقمی وارد کنید.');
    }
    if (step === 'is_student') {
      p.is_student = bool();
      return p.is_student ? askYesNo('is_mashhad_student', 'در دانشگاهی در مشهد تحصیل می‌کنید؟') : askYesNo('is_graduate_student', 'فارغ‌التحصیل دانشگاه هستید؟');
    }
    if (step === 'is_mashhad_student') {
      p.is_mashhad_student = bool();
      return next('university_name', 'نام دانشگاهتان را وارد کنید.');
    }
    if (step === 'university_name') {
      if (isCallback) throw new Error('نام دانشگاه را در یک پیام متنی بفرستید.');
      p.university_name = name(input);
      return next('entrance_year', 'سال ورود به دانشگاه را به‌صورت چهار رقمی وارد کنید.');
    }
    if (step === 'entrance_year') {
      const year = Number(digits(input));
      if (isCallback || !Number.isInteger(year) || !(year >= 1300 && year <= 1500 || year >= 1900 && year <= 2100)) throw new Error('سال ورود را به‌صورت چهار رقمی وارد کنید، مثلاً ۱۴۰۳.');
      p.entrance_year = String(year);
      return askYesNo('is_mast_phd', 'دانشجوی کارشناسی ارشد یا دکتری هستید؟');
    }
    if (step === 'is_mast_phd') {
      p.is_mast_phd = bool();
      return next('student_major', 'نام رشتهٔ تحصیلی‌تان را وارد کنید.');
    }
    if (step === 'student_major') {
      if (isCallback) throw new Error('نام رشته را در یک پیام متنی بفرستید.');
      p.student_major = name(input);
      return confirm();
    }
    if (step === 'is_graduate_student') {
      p.is_graduate_student = bool();
      return askYesNo('is_student_relative', 'عضو خانواده دانشجویان یا کارکنان دانشگاه فردوسی هستید؟');
    }
    if (step === 'is_student_relative') {
      p.is_student_relative = bool();
      return confirm();
    }
    if (step === 'confirm') {
      if (!bool()) {
        await send('ساخت حساب متوقف شد.\n\nبرای شروع دوباره، /add_account را بفرستید.', MENU);
        return store.setState(from.id, 'idle', { last_update_id: update.update_id });
      }
      return saveAccount();
    }
    throw new Error('این مرحله دیگر فعال نیست. با /cancel خارج شوید و برای ساخت حساب دوباره /add_account را بفرستید.');
  }
}

async function collectPages(load) {
  const rows = [];
  for (let offset = 0; offset < 1000; offset += 100) {
    const page = await load({ limit: 100, offset });
    rows.push(...page);
    if (page.length < 100) break;
  }
  return rows;
}
