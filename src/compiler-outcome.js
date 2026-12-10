// Outcome words read straight from the text (quoted spans removed so a memo word cannot fool it).
function outcomeFromText(text) {
  const t = text.replace(/"[^"]*"|“[^”]*”/g, '').toLowerCase().replace(/’/g, "'");
  const decision = /\bdecline it\b/.test(t) ? 'DECLINE' : /\bhold it\b/.test(t) ? 'HOLD' : /\bapprove it\b/.test(t) ? 'APPROVE' : null;
  const reasons = [['account takeover', 'ACCOUNT_TAKEOVER'], ['mule activity', 'MULE_ACTIVITY'], ['social engineering scam', 'SOCIAL_ENGINEERING_SCAM'],
    ['card testing', 'CARD_TESTING'], ['dormant reactivation', 'DORMANT_REACTIVATION'], ['no fraud reason', 'NONE']];
  const reason = (reasons.find(([w]) => t.includes(w)) || [])[1] ?? null;
  const freeze = t.includes('freeze the account');
  const stop = /(don't|do not) check any further rules/.test(t) ? true : t.includes('keep checking the rest') ? false : null;
  return { decision, reason, freeze, stop };
}

module.exports = { outcomeFromText };
