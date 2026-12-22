/**
 * Generator Deep Link standar untuk aplikasi Android OpsLog.
 * Format:
 * opslog://alert?site=<SITE>&area=<AREA>&kota=<KOTA>&downTs=<EPOCH_MS>&minutes=<MENIT>&sender=<SENDER>&msg=<RINGKASAN>
 */
export function buildOpsLogDeepLink({
  site = '',
  area = '',
  kota = '',
  downTs = Date.now(),
  minutes = 0,
  sender = '',
  msg = '',
}) {
  const params = new URLSearchParams();
  params.set('site', String(site || '').toUpperCase().trim());
  params.set('area', String(area || '').trim());
  params.set('kota', String(kota || '').trim());
  params.set('downTs', String(Math.trunc(Number(downTs) || Date.now())));
  params.set('minutes', String(Math.max(0, Math.round(Number(minutes) || 0))));
  params.set('sender', String(sender || '').trim());
  params.set('msg', String(msg || '').trim());

  return `opslog://alert?${params.toString()}`;
}
