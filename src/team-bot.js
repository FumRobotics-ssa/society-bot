import { domainError } from './store.js';
import { TeamRegistrations, teamTag } from './team-registration.js';

const row = (text, callback_data) => [{ text, callback_data }];
const keyboard = (...rows) => ({ inline_keyboard: rows });
const amount = new Intl.NumberFormat('fa-IR');
const list = (members) => members.map((name, position) => `${position === 0 ? 'سرپرست' : 'عضو'}: ${name}`).join('\n');
const draftTag = draft => teamTag(draft.id, draft.name, draft.members_json, draft.document_file_id, draft.price);

export function teamBot({ store, userId, updateKey, send, transition, needAccount, completeReservation, canTakePayment }) {
  const teams = new TeamRegistrations(store);
  const prompt = (kind, id, text) => store.enqueue('sendMessage', {
    chat_id: userId, text, reply_markup: { force_reply: true, input_field_placeholder: kind === 'team' ? 'ارسال مستندات PDF' : 'ارسال رسید' },
    _filePrompt: { kind, id },
  }, `${updateKey}:file-prompt`);
  const showSummary = async draft => {
    const tag = await draftTag(draft);
    return send([
      `🧾 خلاصهٔ ثبت‌نام تیمی «${draft.event_name}»`, `تیم: ${draft.name}\n${list(JSON.parse(draft.members_json))}`,
      `مستندات: ${draft.document_name}\nمبلغ کل تیم: ${amount.format(draft.price)} تومان`,
    ].join('\n\n'), keyboard(
      row('تأیید و ادامه به پرداخت', `tm:confirm:${draft.id}:${tag}`),
      row('ویرایش نام تیم', `tm:name:${draft.id}`), row('ویرایش اعضا', `tm:members:${draft.id}`),
      row('جایگزینی مستندات', `tm:pdf:${draft.id}`),
    ));
  };
  const askName = draft => transition('team_name', { draft_id: draft.id }, `👥 ثبت‌نام تیمی «${draft.event_name}»\n\nنام تیم را وارد کنید.`);
  const askMembers = draft => transition('team_members', { draft_id: draft.id }, [
    `👥 اعضای «${draft.name}» · ${draft.event_name}`,
    `سرپرست: ${JSON.parse(draft.members_json)[0]}`,
    'نام و نام خانوادگی هم‌تیمی‌ها را در یک پیام، هر اسم در یک خط بفرستید. سقف تیم با سرپرست سه نفر است.',
  ].join('\n\n'), draft.team_min_members === 1 ? keyboard(row('فقط خودم', `tm:solo:${draft.id}`)) : undefined);
  const askDocument = draft => prompt('team', draft.id,
    `📎 مستندات تیم «${draft.name}» · ${draft.event_name}\n\nدر پاسخ به همین پیام یک فایل PDF تا ۱۰ مگابایت بفرستید.`);
  const finishMembers = async (draft, teammates) => {
    const saved = await teams.saveDraft(draft, { teammates });
    const state = await store.getState(userId);
    if (state?.step === 'team_members' && state.data.draft_id === draft.id) await store.clearState(userId);
    return saved.document_file_id ? showSummary(saved) : askDocument(saved);
  };
  const manageable = team => team.editing_open && !team.checked_in && (team.status === 'approved' ||
    (['reserved', 'pending'].includes(team.status) && team.expires_at * 1000 > Date.now()));
  const showTeam = async team => {
    const members = JSON.parse(team.members_json);
    const actions = [];
    if (manageable(team)) {
      if (members.length < 3) actions.push(row('افزودن عضو', `tm:add:${team.order_id}`));
      if (members.length > team.team_min_members) {
        const tag = await teamTag(members);
        for (let position = 1; position < members.length; position++) {
          actions.push(row(`حذف ${members[position]}`.slice(0, 60), `tm:remove:${team.order_id}:${position}:${tag}`));
        }
      }
    }
    if (team.status === 'reserved') actions.push(row('ارسال رسید', `p:${team.order_id}`));
    actions.push(row('درخواست از پشتیبانی', `sp:o:${team.order_id}`));
    return send(`👥 ${team.name} · ${team.event_name}\n\n${list(members)}`, keyboard(...actions));
  };

  return {
    teams,
    prompt,
    async begin(eventId) {
      const user = await needAccount();
      if (!user) return;
      const draft = await teams.openDraft(eventId, user);
      if (draft.order_id) return showTeam(await teams.getOrderTeam(draft.order_id, userId));
      if (!draft.name) return askName(draft);
      if (draft.document_file_id) return showSummary(draft);
      if (JSON.parse(draft.members_json).length < draft.team_min_members || !draft.members_ready) return askMembers(draft);
      return askDocument(draft);
    },
    async callback(data) {
      const match = /^tm:([a-z]+):([\da-f-]{1,36})(?::([\da-f]{1,12}))?(?::([\da-f]{12}))?$/.exec(data);
      if (!match) throw domainError('INVALID_INPUT', 'درخواست تیمی معتبر نیست.');
      const [, action, id, value, revision] = match;
      if (action === 'manage' || action === 'add' || action === 'remove' || action === 'delete') {
        const team = await teams.getOrderTeam(id, userId);
        if (action === 'manage') return showTeam(team);
        if (!manageable(team)) throw domainError('TEAM_EDIT_UNAVAILABLE', 'مهلت ویرایش یا اعتبار سفارش تمام شده است. از پشتیبانی پیگیری کنید.');
        if (action === 'add') {
          return transition('team_add', { order_id: id }, `نام و نام خانوادگی عضو جدید تیم «${team.name}» در رویداد «${team.event_name}» را بفرستید.`);
        }
        const members = JSON.parse(team.members_json);
        const index = Number(value);
        if (![1, 2].includes(index) || !members[index] || members.length <= team.team_min_members || revision !== await teamTag(members))
          throw domainError('TEAM_DRAFT_CHANGED');
        if (action === 'remove') {
          return send(`«${members[index]}» از تیم «${team.name}» در رویداد «${team.event_name}» حذف شود؟`,
            keyboard(row('تأیید حذف', `tm:delete:${id}:${index}:${revision}`), row('بازگشت', `tm:manage:${id}`)));
        }
        await teams.changeMembers(team, members.filter((_, position) => position !== index).slice(1), userId);
        return showTeam(await teams.getOrderTeam(id, userId));
      }
      if (action === 'confirm') {
        const submitted = await teams.submittedOrder(id, userId);
        if (submitted) return showTeam(await teams.getOrderTeam(submitted.order_id, userId));
      }
      const draft = await teams.getDraft(id, userId);
      if (action === 'name') return askName(draft);
      if (action === 'members') return askMembers(draft);
      if (action === 'pdf' && draft.name && draft.members_ready) return askDocument(draft);
      if (action === 'solo' && draft.name) return finishMembers(draft, []);
      if (action !== 'confirm' || !draft.name || !draft.document_file_id || !draft.members_ready || value !== await draftTag(draft))
        throw domainError('TEAM_DRAFT_CHANGED');
      if (!canTakePayment) throw domainError('INVALID_INPUT', 'بخش بررسی پرداخت موقتاً در دسترس نیست.');
      const quantity = JSON.parse(draft.members_json).length;
      const result = await store.reserve(userId, draft.event_id, quantity, `team:${draft.id}`,
        { quantity, unit_price: draft.price, pricing_group: 'fixed' }, null, draft);
      return completeReservation(result, draft.event_id);
    },
    async text(step, state, value) {
      if (step === 'team_add') {
        const team = await teams.getOrderTeam(state.order_id, userId);
        await teams.changeMembers(team, [...JSON.parse(team.members_json).slice(1), value], userId);
        await store.clearState(userId);
        return showTeam(await teams.getOrderTeam(team.order_id, userId));
      }
      const draft = await teams.getDraft(state.draft_id, userId);
      if (step === 'team_name') {
        const saved = await teams.saveDraft(draft, { name: value });
        if (saved.document_file_id) {
          await store.clearState(userId);
          return showSummary(saved);
        }
        if (!saved.members_ready) return askMembers(saved);
        await store.clearState(userId);
        return askDocument(saved);
      }
      return finishMembers(draft, value.split(/\r?\n/).map(line => line.trim()).filter(Boolean));
    },
    async document(target, replyId, file) {
      const saved = await teams.receiveDocument(target.id, userId, replyId, file);
      return showSummary(saved);
    },
  };
}
