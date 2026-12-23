import { API } from '../core/config.js';
import { api } from '../core/api.js';
import { element, setMessage, clearMessage, setPending } from '../core/dom.js';
import { loadNotifications } from '../core/notifications.js';
import { requestStatus, requestTopic, requestJournalHeader, requestJournalRow, requestStatusBadge } from '../core/requests.js';
import { openWorkflowApproval } from './approval-workflow.js';
import { CATALOG_FIELD_LABELS, catalogValueLabel, catalogProductTitle, catalogPropertyLabel } from '../core/catalog-presentation.js';

const APPROVAL_FIELD_LABELS = CATALOG_FIELD_LABELS;

let approvalTarget = null;




function catalogDialog() {
  const dialog = element('catalog-approval-dialog');
  return dialog instanceof HTMLDialogElement ? dialog : null;
}
function closeCatalogDialog() {
  catalogDialog()?.close();
}
function proposalChanges(proposal) {
  const base = proposal?.base_payload || {};
  const proposed = proposal?.proposed_payload || {};
  return Object.keys(proposed)
    .filter((key) => JSON.stringify(base[key] ?? null) !== JSON.stringify(proposed[key] ?? null))
    .map((key) => ({
      key,
      label: catalogPropertyLabel(key),
      before: base[key],
      after: proposed[key]
    }));
}

function makeDiffRow(change, compact = false) {
  const row = document.createElement('div');
  row.className = `catalog-approval-diff-row${compact ? ' is-compact' : ''}`;
  const field = document.createElement('strong');
  field.className = 'catalog-approval-field-name';
  field.textContent = change.label;
  function valueCell(caption, value, className) {
    const cell = document.createElement('div');
    cell.className = 'catalog-approval-value-cell';
    const hint = document.createElement('small');
    hint.textContent = caption;
    const text = document.createElement('span');
    text.className = className;
    text.textContent = catalogValueLabel(change.key, value);
    cell.append(hint, text);
    return cell;
  }
  row.append(field, valueCell('Было', change.before, 'catalog-approval-before'),
    valueCell('Станет', change.after, 'catalog-approval-after'));
  return row;
}

function renderApprovals(proposals) {
  const list = element('catalog-approvals-list');
  const empty = element('catalog-approvals-empty');
  if (!list || !empty) return;
  list.replaceChildren();
  const table = document.createElement('div');
  table.className = 'request-journal';
  table.append(requestJournalHeader());
  for (const proposal of proposals) table.append(requestJournalRow(proposal, openApproval));
  const scroller = document.createElement('div');
  scroller.className = 'request-journal-scroller';
  scroller.append(table);
  list.append(scroller);
  empty.textContent = element('catalog-approvals-filter')?.value === 'history'
    ? 'Завершённых заявок пока нет.' : 'Заявок в выбранном разделе нет.';
  empty.classList.toggle('is-hidden', proposals.length !== 0);
}

async function loadApprovals() {
  const button = element('refresh-catalog-approvals');
  if (button) setPending(button, true, 'Обновляем…');
  try {
    const filter = element('catalog-approvals-filter')?.value || 'all';
    const url = filter === 'all' ? API.adminManagerProposals : `${API.adminManagerProposals}?status=${filter}`;
    const proposals = await api.get(url);
    renderApprovals(Array.isArray(proposals) ? proposals : []);
    const requested = new URLSearchParams(window.location.search).get('request');
    const chosen = Array.isArray(proposals) && proposals.find((item) => String(item.id) === requested);
    if (chosen) {
      history.replaceState(history.state, '', '/approvals');
      openApproval(chosen);
    }
    clearMessage('catalog-approvals-message');
  } catch (error) {
    setMessage('catalog-approvals-message', error.message);
  } finally {
    if (button) setPending(button, false, 'Обновляем…');
  }
}

function syncReplyRequirement() {
  const button = element('catalog-approval-approve');
  if (!button) return;
  button.disabled = approvalTarget?.entity_type === 'message'
    && approvalTarget?.status === 'pending'
    && !String(element('catalog-approval-comment')?.value || '').trim();
}

function appendManagerErrorDiagnostics(proposal, host) {
  if (proposal.entity_type !== 'message' || proposal.title !== 'Сообщение об ошибке менеджера') return;
  void api.get(API.adminManagerProposals + '/' + proposal.id + '/history').then((events) => {
    if (!host.isConnected || host.dataset.requestId !== String(proposal.id)) return;
    const report = Array.isArray(events) ? events.find((item) => item.action === 'error_report') : null;
    if (!report?.details) return;
    const details = document.createElement('details');
    details.className = 'crm-workflow-history';
    const summary = document.createElement('summary');
    summary.textContent = 'Техническая информация';
    const pre = document.createElement('pre');
    pre.textContent = JSON.stringify(report.details, null, 2);
    details.append(summary, pre);
    host.append(details);
  }).catch (() => { /* The main report remains visible in the description. */ });
}

function openApproval(proposal) {
  approvalTarget = proposal;
  const dialog = catalogDialog('catalog-approval-dialog');
  const diff = element('catalog-approval-diff');
  if (!dialog || !diff) return;
  document.querySelectorAll('[data-crm-dynamic-action]').forEach((node) => node.remove());
  const isMessage = proposal.entity_type === 'message';
  element('catalog-approval-title').textContent = requestTopic(proposal);
  const meta = element('catalog-approval-meta');
  meta.replaceChildren(document.createTextNode([
    `Карточка №${proposal.id}`, `Менеджер ${proposal.manager_username}`, proposal.location_name
  ].filter(Boolean).join(' · ') + ' · '), requestStatusBadge(proposal));
  const historical = proposal.status !== 'pending';
  element('catalog-approval-approve').textContent = isMessage ? 'Завершить' : 'Принять изменение';
  const commentField = element('catalog-approval-comment-field');
  const commentInput = element('catalog-approval-comment');
  const commentLabel = commentField?.querySelector('span');
  if (commentLabel) commentLabel.textContent = isMessage ? 'Ответ менеджеру' : 'Комментарий менеджеру';
  if (commentInput) {
    commentInput.required = isMessage;
    commentInput.placeholder = isMessage ? 'Напишите ответ менеджеру' : 'Необязательно';
  }
  element('catalog-approval-approve').hidden = historical;
  element('catalog-approval-reject').hidden = historical;
  element('catalog-approval-comment-field').hidden = historical;
  const historyDetail = element('catalog-approval-history-detail');
  historyDetail.hidden = !historical;
  historyDetail.textContent = historical
    ? [
      proposal.reviewer_username ? `Администратор: ${proposal.reviewer_username}` : '',
      proposal.review_comment ? `Ответ: ${proposal.review_comment}` : ''
    ].filter(Boolean).join(' · ')
    : '';
  element('catalog-approval-comment').value = '';
  syncReplyRequirement();
  clearMessage('catalog-approval-message');
  diff.dataset.requestId = String(proposal.id);
  diff.replaceChildren();
  if (proposal.entity_type === 'request') {
    const onDone = async () => {
      closeApproval();
      await Promise.all([loadApprovals(), loadNotifications()]);
    };
    openWorkflowApproval(proposal, { onDone });
    if (!dialog.open) dialog.showModal();
    return;
  }
  const changes = proposalChanges(proposal);
  if (proposal.entity_type === 'product') {
    const title = document.createElement('strong');
    title.className = 'crm-product-title';
    title.textContent = catalogProductTitle({ ...proposal.base_payload, ...proposal.proposed_payload });
    diff.append(title);
  }
  if (proposal.description) {
    const message = document.createElement('p');
    message.className = 'catalog-approval-no-changes';
    message.textContent = proposal.description;
    diff.append(message);
  }
  appendManagerErrorDiagnostics(proposal, diff);
  if (!changes.length && !proposal.description) {
    const empty = document.createElement('p');
    empty.className = 'catalog-approval-no-changes';
    empty.textContent = 'Без изменений данных.';
    diff.append(empty);
  } else {
    for (const change of changes) diff.append(makeDiffRow(change));
  }
  if (isMessage && !historical) {
    const reworkButton = document.createElement('button');
    reworkButton.type = 'button';
    reworkButton.className = 'button button-secondary';
    reworkButton.textContent = 'На доработку';
    reworkButton.dataset.crmDynamicAction = 'true';
    reworkButton.addEventListener('click', () => { void decideApproval('rework'); });
    document.querySelector('.catalog-approval-actions')?.append(reworkButton);
  }
  const removeButton = document.createElement('button');
  removeButton.type = 'button';
  removeButton.className = 'button button-secondary';
  removeButton.textContent = 'Удалить заявку';
  removeButton.dataset.crmDynamicAction = 'true';
  removeButton.addEventListener('click', async() => {
    if (!window.confirm('Удалить заявку №' + proposal.id + '?')) return;
    try {
      await api.delete(API.adminManagerProposals + '/' + proposal.id);
      closeApproval();
      await loadApprovals();
    } catch (error) {
      setMessage('catalog-approval-message', error.message);
    }
  });
  document.querySelector('.catalog-approval-actions')?.append(removeButton);
  if (!dialog.open) dialog.showModal();
}

function closeApproval() {
  approvalTarget = null;
  closeCatalogDialog('catalog-approval-dialog');
  clearMessage('catalog-approval-message');
}

async function decideApproval(decision) {
  if (!approvalTarget) return;
  const approve = element('catalog-approval-approve');
  const reject = element('catalog-approval-reject');
  approve.disabled = true;
  reject.disabled = true;
  try {
    const comment = String(element('catalog-approval-comment')?.value || '').trim();
    if (decision === 'rework' && comment.length < 10) {
      setMessage('catalog-approval-message', 'Комментарий для доработки должен содержать минимум 10 символов.');
      return;
    }
    if (decision === 'approve' && approvalTarget.entity_type === 'message' && !comment) {
      setMessage('catalog-approval-message', 'Перед завершением заявки напишите ответ менеджеру.');
      return;
    }
    const wasMessage = approvalTarget.entity_type === 'message';
    await api.post(`${API.adminManagerProposals}/${approvalTarget.id}/${decision}`, { comment });
    closeApproval();
    await Promise.all([loadApprovals(), loadNotifications()]);
    setMessage('catalog-approvals-message', decision === 'approve'
      ? (wasMessage ? 'Обращение завершено. Ответ сохранён.' : 'Изменения применены.')
      : decision === 'rework' ? 'Заявка возвращена менеджеру на доработку.' : 'Заявка отклонена.', 'success');
  } catch (error) {
    setMessage('catalog-approval-message', error.message);
    if (error?.status === 409) await loadApprovals();
  } finally {
    approve.disabled = false;
    reject.disabled = false;
    syncReplyRequirement();
  }
}


export function initialiseApprovals() {
  // The dialog must be part of <main>: client-side navigation only mounts <main>.
  void loadApprovals();
  element('refresh-catalog-approvals')?.addEventListener('click', () => { void loadApprovals(); });
  element('catalog-approvals-filter')?.addEventListener('change', () => { void loadApprovals(); });
  catalogDialog()?.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) closeApproval();
  });
  element('catalog-approval-close')?.addEventListener('click', closeApproval);
  element('catalog-approval-approve')?.addEventListener('click', () => { void decideApproval('approve'); });
  element('catalog-approval-comment')?.addEventListener('input', syncReplyRequirement);
  element('catalog-approval-reject')?.addEventListener('click', () => { void decideApproval('reject'); });
}
