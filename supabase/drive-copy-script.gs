// Pink Bird Fleet -> Google Drive copy
// Copies service photos, receipts and papers uploaded in the app into
// My Drive > Pink Bird Pro > SHOP > VEHICLE MAINTENENCE > Service Records > (vehicle)
// Runs every 15 minutes in Erik's Google account. Setup: paste this in, run "setup" once, tap Allow.

const SYNC_URL = 'https://etplgbxtlddzlxuexoax.supabase.co/functions/v1/drive-sync';
const SYNC_KEY = 'PASTE-KEY-FROM-SUPABASE-VAULT (drive_sync_secret)';
const PARENT_PATH = ['Pink Bird Pro', 'SHOP', 'VEHICLE MAINTENENCE'];
const RECORDS_FOLDER = 'Service Records';

function setup() {
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('copyNewFiles').timeBased().everyMinutes(15).create();
  recordsFolder_();
  copyNewFiles();
  Logger.log('All set. New uploads will be copied every 15 minutes.');
}

function copyNewFiles() {
  const root = recordsFolder_();
  let copied = 0;
  for (let round = 0; round < 10; round++) {
    const res = UrlFetchApp.fetch(SYNC_URL, { headers: { 'x-sync-secret': SYNC_KEY }, muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw new Error('App answered ' + res.getResponseCode() + ': ' + res.getContentText());
    const files = JSON.parse(res.getContentText()).files || [];
    if (!files.length) break;
    for (const f of files) {
      const blob = UrlFetchApp.fetch(f.url).getBlob().setName(f.name);
      let folder = root;
      f.folder.split('/').forEach((n) => { folder = child_(folder, n, true); });
      const file = folder.createFile(blob);
      UrlFetchApp.fetch(SYNC_URL, { method: 'post', contentType: 'application/json', headers: { 'x-sync-secret': SYNC_KEY },
        payload: JSON.stringify({ id: f.id, drive_file_id: file.getId() }) });
      copied++;
    }
  }
  Logger.log('Copied ' + copied + ' file(s).');
}

function recordsFolder_() {
  let folder = DriveApp.getRootFolder();
  PARENT_PATH.forEach((n) => {
    const next = child_(folder, n, false);
    if (!next) throw new Error('Could not find the folder "' + n + '" in My Drive > ' + PARENT_PATH.join(' > '));
    folder = next;
  });
  return child_(folder, RECORDS_FOLDER, true);
}

function child_(folder, name, create) {
  const it = folder.getFoldersByName(name);
  if (it.hasNext()) return it.next();
  return create ? folder.createFolder(name) : null;
}
