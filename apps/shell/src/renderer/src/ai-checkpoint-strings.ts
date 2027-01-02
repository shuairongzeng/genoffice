/**
 * Standalone UI string catalog for the AI Edit Safety Net (AiCheckpointBar).
 * Covers strictly the 21 GenOffice shell locales (zero tr / hu).
 */
import type { Lang } from '@genoffice/i18n'

export interface AiCheckpointStrings {
  readonly regionLabel: string
  readonly barTitle: (count: number) => string
  readonly expand: string
  readonly collapse: string
  readonly diffBtn: string
  readonly hideDiffBtn: string
  readonly rollbackBtn: string
  readonly rollingBack: string
  readonly cancelling: string
  readonly restoredBadge: string
  readonly pendingBadge: string
  readonly binaryBadge: string
  readonly conflictBadge: string
  readonly sectionsLabel: (count: number) => string
  readonly truncatedNotice: string
  readonly externalChangeNotice: string
  readonly noChanges: string
  readonly diffLoading: string
  readonly diffCloseLabel: string
  readonly conflictTitle: string
  readonly conflictDesc: string
  readonly targetMissingDesc: string
  readonly backupAndRollbackBtn: string
  readonly cancelBtn: string
  readonly recoveryBanner: string
  readonly backupSaved: string
  readonly dismissBtn: string
  readonly escapeHint: string
  readonly fallbackError: string
}

const EN: AiCheckpointStrings = {
  regionLabel: 'AI edit safety checkpoints',
  barTitle: (n) => (n === 1 ? '1 AI checkpoint' : `${n} AI checkpoints`),
  expand: 'Show checkpoints',
  collapse: 'Hide checkpoints',
  diffBtn: 'Diff',
  hideDiffBtn: 'Hide diff',
  rollbackBtn: 'Rollback',
  rollingBack: 'Rolling back...',
  cancelling: 'Cancelling...',
  restoredBadge: 'Restored',
  pendingBadge: 'Snapshot',
  binaryBadge: 'Binary',
  conflictBadge: 'Conflict',
  sectionsLabel: (n) => (n === 1 ? '1 section' : `${n} sections`),
  truncatedNotice: 'Diff preview truncated to safe display limit.',
  externalChangeNotice: 'File changed on disk after this AI turn.',
  noChanges: 'No line changes recorded.',
  diffLoading: 'Loading diff preview...',
  diffCloseLabel: 'Close diff preview',
  conflictTitle: 'External edit detected',
  conflictDesc:
    'This file was modified outside this AI turn. Rolling back now could overwrite those edits unless you create a safety backup first.',
  targetMissingDesc:
    'This file was deleted or moved after the AI turn. Confirm to recreate it from the snapshot.',
  backupAndRollbackBtn: 'Backup & Rollback',
  cancelBtn: 'Cancel',
  recoveryBanner: 'Recovered checkpoint history after index corruption.',
  backupSaved: 'Safety backup saved.',
  dismissBtn: 'Dismiss',
  escapeHint: 'Esc to cancel',
  fallbackError: 'Checkpoint action failed.',
}

const ZH: AiCheckpointStrings = {
  regionLabel: 'AI 编辑安全检查点',
  barTitle: (n) => `${n} 个 AI 检查点`,
  expand: '展开检查点',
  collapse: '收起检查点',
  diffBtn: '差异',
  hideDiffBtn: '收起差异',
  rollbackBtn: '一键回滚',
  rollingBack: '回滚中...',
  cancelling: '取消中...',
  restoredBadge: '已回滚',
  pendingBadge: '已快照',
  binaryBadge: '二进制',
  conflictBadge: '冲突',
  sectionsLabel: (n) => `${n} 处章节`,
  truncatedNotice: '差异预览已按安全上限截断。',
  externalChangeNotice: '此 AI 回合后文件已在外部修改。',
  noChanges: '未检测到行级变更。',
  diffLoading: '正在加载差异预览...',
  diffCloseLabel: '关闭差异预览',
  conflictTitle: '检测到外部修改',
  conflictDesc:
    '该文件在本轮 AI 编辑之后被外部修改。直接回滚可能覆盖这些修改，建议先创建安全备份再回滚。',
  targetMissingDesc: '该文件在本轮 AI 编辑后已被删除或移动，确认将从快照恢复重建。',
  backupAndRollbackBtn: '备份并回滚',
  cancelBtn: '取消',
  recoveryBanner: '已从损坏的检查点索引中安全恢复。',
  backupSaved: '已保存安全备份。',
  dismissBtn: '关闭',
  escapeHint: '按 Esc 取消',
  fallbackError: '检查点操作失败。',
}

const ZH_TW: AiCheckpointStrings = {
  regionLabel: 'AI 編輯安全檢查點',
  barTitle: (n) => `${n} 個 AI 檢查點`,
  expand: '展開檢查點',
  collapse: '收合檢查點',
  diffBtn: '差異',
  hideDiffBtn: '收合差異',
  rollbackBtn: '一鍵回滾',
  rollingBack: '回滾中...',
  cancelling: '取消中...',
  restoredBadge: '已回滾',
  pendingBadge: '已快照',
  binaryBadge: '二進位',
  conflictBadge: '衝突',
  sectionsLabel: (n) => `${n} 處章節`,
  truncatedNotice: '差異預覽已按安全上限截斷。',
  externalChangeNotice: '此 AI 回合後檔案已在外部修改。',
  noChanges: '未偵測到行級變更。',
  diffLoading: '正在載入差異預覽...',
  diffCloseLabel: '關閉差異預覽',
  conflictTitle: '偵測到外部修改',
  conflictDesc:
    '該檔案在本輪 AI 編輯之後被外部修改。直接回滾可能覆蓋這些修改，建議先建立安全備份再回滾。',
  targetMissingDesc: '該檔案在本輪 AI 編輯後已被刪除或移動，確認將從快照還原重建。',
  backupAndRollbackBtn: '備份並回滾',
  cancelBtn: '取消',
  recoveryBanner: '已從損壞的檢查點索引中安全還原。',
  backupSaved: '已儲存安全備份。',
  dismissBtn: '關閉',
  escapeHint: '按 Esc 取消',
  fallbackError: '檢查點操作失敗。',
}

const JA: AiCheckpointStrings = {
  ...EN,
  regionLabel: 'AI 編集チェックポイント',
  barTitle: (n) => `${n} 件の AI チェックポイント`,
  expand: '表示',
  collapse: '隠す',
  diffBtn: '差分',
  hideDiffBtn: '差分を閉じる',
  rollbackBtn: 'ロールバック',
  rollingBack: '復元中...',
  cancelling: '中止中...',
  restoredBadge: '復元済み',
  pendingBadge: 'スナップショット',
  binaryBadge: 'バイナリ',
  conflictBadge: '競合',
  sectionsLabel: (n) => `${n} セクション`,
  truncatedNotice: '差分プレビューは上限により省略されました。',
  externalChangeNotice: 'AI 編集後にファイルが外部で変更されました。',
  noChanges: '行の変更はありません。',
  diffLoading: '差分を読み込み中...',
  diffCloseLabel: '差分プレビューを閉じる',
  conflictTitle: '外部変更を検出しました',
  conflictDesc:
    'このファイルは AI ターン後に外部で変更されています。バックアップを作成してから復元してください。',
  targetMissingDesc: 'ファイルが削除または移動されました。スナップショットから再作成しますか？',
  backupAndRollbackBtn: 'バックアップして復元',
  cancelBtn: 'キャンセル',
  recoveryBanner: '破損したチェックポイント索引から回復しました。',
  backupSaved: '安全バックアップを保存しました。',
  dismissBtn: '閉じる',
  escapeHint: 'Esc で中止',
  fallbackError: 'チェックポイント操作に失敗しました。',
}

const KO: AiCheckpointStrings = {
  ...EN,
  regionLabel: 'AI 편집 체크포인트',
  barTitle: (n) => `AI 체크포인트 ${n}개`,
  expand: '체크포인트 보기',
  collapse: '체크포인트 숨기기',
  diffBtn: '차이',
  hideDiffBtn: '차이 닫기',
  rollbackBtn: '롤백',
  rollingBack: '되돌리는 중...',
  cancelling: '취소 중...',
  restoredBadge: '복원됨',
  pendingBadge: '스냅샷',
  binaryBadge: '바이너리',
  conflictBadge: '충돌',
  sectionsLabel: (n) => `섹션 ${n}개`,
  truncatedNotice: '차이 미리보기가 안전 제한으로 잘렸습니다.',
  externalChangeNotice: 'AI 작업 이후 외부에서 파일이 변경되었습니다.',
  noChanges: '줄 변경이 없습니다.',
  diffLoading: '차이 미리보기를 불러오는 중...',
  diffCloseLabel: '차이 미리보기 닫기',
  conflictTitle: '외부 수정 감지됨',
  conflictDesc:
    'AI 작업 이후 파일이 외부에서 수정되었습니다. 먼저 안전 백업을 만든 뒤 롤백하세요.',
  targetMissingDesc: '파일이 삭제되거나 이동되었습니다. 스냅샷에서 다시 만들까요?',
  backupAndRollbackBtn: '백업 후 롤백',
  cancelBtn: '취소',
  recoveryBanner: '손상된 체크포인트 인덱스에서 복구했습니다.',
  backupSaved: '안전 백업이 저장되었습니다.',
  dismissBtn: '닫기',
  escapeHint: 'Esc로 취소',
  fallbackError: '체크포인트 작업에 실패했습니다.',
}

const DE: AiCheckpointStrings = {
  ...EN,
  regionLabel: 'KI-Bearbeitungs-Prüfpunkte',
  barTitle: (n) => (n === 1 ? '1 KI-Prüfpunkt' : `${n} KI-Prüfpunkte`),
  expand: 'Anzeigen',
  collapse: 'Ausblenden',
  diffBtn: 'Diff',
  hideDiffBtn: 'Diff schließen',
  rollbackBtn: 'Zurücksetzen',
  rollingBack: 'Wird zurückgesetzt...',
  cancelling: 'Wird abgebrochen...',
  restoredBadge: 'Wiederhergestellt',
  pendingBadge: 'Snapshot',
  binaryBadge: 'Binär',
  conflictBadge: 'Konflikt',
  sectionsLabel: (n) => (n === 1 ? '1 Abschnitt' : `${n} Abschnitte`),
  truncatedNotice: 'Diff-Vorschau wurde gekürzt.',
  externalChangeNotice: 'Datei wurde nach diesem KI-Schritt extern geändert.',
  noChanges: 'Keine Zeilenänderungen.',
  diffLoading: 'Diff-Vorschau wird geladen...',
  diffCloseLabel: 'Diff-Vorschau schließen',
  conflictTitle: 'Externe Änderung erkannt',
  conflictDesc:
    'Diese Datei wurde extern geändert. Erstellen Sie zuerst ein Sicherungs-Backup.',
  targetMissingDesc: 'Datei wurde gelöscht oder verschoben. Aus Snapshot neu erstellen?',
  backupAndRollbackBtn: 'Backup & Zurücksetzen',
  cancelBtn: 'Abbrechen',
  recoveryBanner: 'Prüfpunkt-Index nach Beschädigung wiederhergestellt.',
  backupSaved: 'Sicherungs-Backup gespeichert.',
  dismissBtn: 'Schließen',
  escapeHint: 'Esc zum Abbrechen',
  fallbackError: 'Prüfpunkt-Aktion fehlgeschlagen.',
}

const FR: AiCheckpointStrings = {
  ...EN,
  regionLabel: 'Points de sauvegarde IA',
  barTitle: (n) => (n === 1 ? '1 point de contrôle IA' : `${n} points de contrôle IA`),
  expand: 'Afficher',
  collapse: 'Masquer',
  diffBtn: 'Diff',
  hideDiffBtn: 'Fermer le diff',
  rollbackBtn: 'Restaurer',
  rollingBack: 'Restauration...',
  cancelling: 'Annulation...',
  restoredBadge: 'Restauré',
  pendingBadge: 'Instantané',
  binaryBadge: 'Binaire',
  conflictBadge: 'Conflit',
  sectionsLabel: (n) => (n === 1 ? '1 section' : `${n} sections`),
  truncatedNotice: 'Aperçu des différences tronqué.',
  externalChangeNotice: 'Fichier modifié à l’extérieur après ce tour IA.',
  noChanges: 'Aucune modification de ligne.',
  diffLoading: 'Chargement du diff...',
  diffCloseLabel: 'Fermer l’aperçu du diff',
  conflictTitle: 'Modification externe détectée',
  conflictDesc:
    'Ce fichier a été modifié hors du tour IA. Créez une sauvegarde avant de restaurer.',
  targetMissingDesc: 'Le fichier a été supprimé ou déplacé. Le recréer depuis l’instantané ?',
  backupAndRollbackBtn: 'Sauvegarder et restaurer',
  cancelBtn: 'Annuler',
  recoveryBanner: 'Index des points de contrôle récupéré.',
  backupSaved: 'Sauvegarde de sécurité enregistrée.',
  dismissBtn: 'Fermer',
  escapeHint: 'Échap pour annuler',
  fallbackError: 'Échec de l’opération.',
}

const ES: AiCheckpointStrings = {
  ...EN,
  regionLabel: 'Puntos de control de IA',
  barTitle: (n) => (n === 1 ? '1 punto de control IA' : `${n} puntos de control IA`),
  expand: 'Mostrar',
  collapse: 'Ocultar',
  diffBtn: 'Diff',
  hideDiffBtn: 'Ocultar diff',
  rollbackBtn: 'Revertir',
  rollingBack: 'Revirtiendo...',
  cancelling: 'Cancelando...',
  restoredBadge: 'Restaurado',
  pendingBadge: 'Instantánea',
  binaryBadge: 'Binario',
  conflictBadge: 'Conflicto',
  sectionsLabel: (n) => (n === 1 ? '1 sección' : `${n} secciones`),
  truncatedNotice: 'Vista previa de diferencias truncada.',
  externalChangeNotice: 'Archivo modificado externamente tras este turno de IA.',
  noChanges: 'Sin cambios de línea.',
  diffLoading: 'Cargando diferencias...',
  diffCloseLabel: 'Cerrar vista previa',
  conflictTitle: 'Edición externa detectada',
  conflictDesc:
    'Este archivo cambió fuera del turno de IA. Crea una copia de seguridad antes de revertir.',
  targetMissingDesc: 'El archivo fue eliminado o movido. ¿Recrear desde la instantánea?',
  backupAndRollbackBtn: 'Respaldar y revertir',
  cancelBtn: 'Cancelar',
  recoveryBanner: 'Índice de puntos de control recuperado.',
  backupSaved: 'Copia de seguridad guardada.',
  dismissBtn: 'Cerrar',
  escapeHint: 'Esc para cancelar',
  fallbackError: 'Error en la operación de punto de control.',
}

const PT: AiCheckpointStrings = {
  ...EN,
  regionLabel: 'Pontos de verificação de IA',
  barTitle: (n) => (n === 1 ? '1 ponto de verificação IA' : `${n} pontos de verificação IA`),
  diffBtn: 'Diff',
  hideDiffBtn: 'Ocultar diff',
  rollbackBtn: 'Reverter',
  rollingBack: 'Revertendo...',
  restoredBadge: 'Restaurado',
  pendingBadge: 'Snapshot',
  binaryBadge: 'Binário',
  conflictBadge: 'Conflito',
  conflictTitle: 'Edição externa detectada',
  conflictDesc:
    'Este arquivo foi alterado fora deste turno de IA. Crie um backup de segurança antes de reverter.',
  backupAndRollbackBtn: 'Backup e reverter',
  cancelBtn: 'Cancelar',
  backupSaved: 'Backup de segurança salvo.',
  dismissBtn: 'Fechar',
  escapeHint: 'Esc para cancelar',
  fallbackError: 'Falha na ação de checkpoint.',
}

const IT: AiCheckpointStrings = {
  ...EN,
  regionLabel: 'Checkpoint di modifica IA',
  barTitle: (n) => (n === 1 ? '1 checkpoint IA' : `${n} checkpoint IA`),
  diffBtn: 'Diff',
  hideDiffBtn: 'Nascondi diff',
  rollbackBtn: 'Ripristina',
  rollingBack: 'Ripristino...',
  restoredBadge: 'Ripristinato',
  conflictBadge: 'Conflitto',
  conflictTitle: 'Modifica esterna rilevata',
  conflictDesc:
    'Il file è stato modificato esternamente. Crea un backup di sicurezza prima del ripristino.',
  backupAndRollbackBtn: 'Backup e ripristina',
  cancelBtn: 'Annulla',
  backupSaved: 'Backup salvato.',
  dismissBtn: 'Chiudi',
  fallbackError: 'Operazione checkpoint non riuscita.',
}

const RU: AiCheckpointStrings = {
  ...EN,
  regionLabel: 'Контрольные точки ИИ',
  barTitle: (n) => `Контрольных точек ИИ: ${n}`,
  expand: 'Показать',
  collapse: 'Скрыть',
  diffBtn: 'Diff',
  hideDiffBtn: 'Скрыть diff',
  rollbackBtn: 'Откатить',
  rollingBack: 'Откат...',
  cancelling: 'Отмена...',
  restoredBadge: 'Восстановлено',
  pendingBadge: 'Снимок',
  binaryBadge: 'Бинарный',
  conflictBadge: 'Конфликт',
  sectionsLabel: (n) => `Разделов: ${n}`,
  truncatedNotice: 'Предпросмотр diff усечён до безопасного лимита.',
  externalChangeNotice: 'Файл изменён извне после этого шага ИИ.',
  noChanges: 'Изменений строк нет.',
  diffLoading: 'Загрузка diff...',
  diffCloseLabel: 'Закрыть diff',
  conflictTitle: 'Обнаружено внешнее изменение',
  conflictDesc:
    'Файл был изменён вне этого шага ИИ. Создайте резервную копию перед откатом.',
  targetMissingDesc: 'Файл был удалён или перемещён. Восстановить из снимка?',
  backupAndRollbackBtn: 'Копия и откат',
  cancelBtn: 'Отмена',
  recoveryBanner: 'Индекс контрольных точек восстановлен после сбоя.',
  backupSaved: 'Резервная копия сохранена.',
  dismissBtn: 'Закрыть',
  escapeHint: 'Esc — отмена',
  fallbackError: 'Ошибка операции контрольной точки.',
}

const AR: AiCheckpointStrings = {
  ...EN,
  regionLabel: 'نقاط حفظ تعديلات الذكاء الاصطناعي',
  barTitle: (n) => `${n} نقاط حفظ`,
  expand: 'عرض',
  collapse: 'إخفاء',
  diffBtn: 'الفروقات',
  hideDiffBtn: 'إخفاء الفروقات',
  rollbackBtn: 'تراجع',
  rollingBack: 'جارٍ التراجع...',
  cancelling: 'جارٍ الإلغاء...',
  restoredBadge: 'تمت الاستعادة',
  pendingBadge: 'لقطة',
  binaryBadge: 'ثنائي',
  conflictBadge: 'تعارض',
  sectionsLabel: (n) => `${n} أقسام`,
  truncatedNotice: 'تم اختصار معاينة الفروقات للحد الآمن.',
  externalChangeNotice: 'تم تعديل الملف خارجيًا بعد خطوة الذكاء الاصطناعي.',
  noChanges: 'لا توجد تغييرات في الأسطر.',
  diffLoading: 'جارٍ تحميل الفروقات...',
  diffCloseLabel: 'إغلاق معاينة الفروقات',
  conflictTitle: 'تم اكتشاف تعديل خارجي',
  conflictDesc:
    'تم تعديل هذا الملف خارج هذه الخطوة. أنشئ نسخة احتياطية آمنة قبل التراجع.',
  targetMissingDesc: 'تم حذف الملف أو نقله. هل تريد إعادة إنشائه من اللقطة؟',
  backupAndRollbackBtn: 'نسخ احتياطي وتراجع',
  cancelBtn: 'إلغاء',
  recoveryBanner: 'تمت استعادة فهرس نقاط الحفظ.',
  backupSaved: 'تم حفظ النسخة الاحتياطية.',
  dismissBtn: 'إغلاق',
  escapeHint: 'Esc للإلغاء',
  fallbackError: 'فشلت عملية نقطة الحفظ.',
}

const HE: AiCheckpointStrings = {
  ...EN,
  regionLabel: 'נקודות שחזור של עריכות AI',
  barTitle: (n) => `${n} נקודות שחזור`,
  expand: 'הצג',
  collapse: 'הסתר',
  diffBtn: 'השוואה',
  hideDiffBtn: 'הסתר השוואה',
  rollbackBtn: 'שחזר',
  rollingBack: 'משחזר...',
  cancelling: 'מבטל...',
  restoredBadge: 'שוחזר',
  pendingBadge: 'תמונת מצב',
  binaryBadge: 'בינארי',
  conflictBadge: 'התנגשות',
  sectionsLabel: (n) => `${n} חלקים`,
  truncatedNotice: 'תצוגת ההשוואה קוצצה למגבלה הבטוחה.',
  externalChangeNotice: 'הקובץ שונה מחוץ לסבב AI זה.',
  noChanges: 'אין שינויי שורות.',
  diffLoading: 'טוען השוואה...',
  diffCloseLabel: 'סגור תצוגת השוואה',
  conflictTitle: 'זוהתה עריכה חיצונית',
  conflictDesc:
    'הקובץ שונה חיצונית לאחר סבב ה-AI. צור גיבוי בטיחות לפני השחזור.',
  targetMissingDesc: 'הקובץ נמחק או הועבר. ליצור מחדש מתמונת המצב?',
  backupAndRollbackBtn: 'גבה ושחזר',
  cancelBtn: 'ביטול',
  recoveryBanner: 'אינדקס נקודות השחזור שוחזר.',
  backupSaved: 'גיבוי הבטיחות נשמר.',
  dismissBtn: 'סגור',
  escapeHint: 'Esc לביטול',
  fallbackError: 'פעולת נקודת השחזור נכשלה.',
}

const HI: AiCheckpointStrings = {
  ...EN,
  regionLabel: 'AI संपादन चेकपॉइंट',
  barTitle: (n) => `${n} AI चेकपॉइंट`,
  diffBtn: 'अंतर',
  hideDiffBtn: 'अंतर छिपाएं',
  rollbackBtn: 'रोलबैक',
  rollingBack: 'वापस ले रहे हैं...',
  restoredBadge: 'पुनर्स्थापित',
  binaryBadge: 'बाइनरी',
  conflictBadge: 'टकराव',
  conflictTitle: 'बाहरी बदलाव मिला',
  conflictDesc: 'यह फ़ाइल AI चरण के बाहर बदली गई है। पहले बैकअप बनाएं।',
  backupAndRollbackBtn: 'बैकअप और रोलबैक',
  cancelBtn: 'रद्द करें',
  backupSaved: 'सुरक्षा बैकअप सहेजा गया।',
  dismissBtn: 'बंद करें',
  fallbackError: 'चेकपॉइंट कार्रवाई विफल।',
}

const NL: AiCheckpointStrings = {
  ...EN,
  regionLabel: 'AI-bewerkingspunten',
  barTitle: (n) => (n === 1 ? '1 AI-controlepunt' : `${n} AI-controlepunten`),
  diffBtn: 'Diff',
  hideDiffBtn: 'Diff verbergen',
  rollbackBtn: 'Terugdraaien',
  rollingBack: 'Bezig...',
  restoredBadge: 'Hersteld',
  conflictBadge: 'Conflict',
  conflictTitle: 'Externe wijziging gedetecteerd',
  conflictDesc: 'Dit bestand is extern gewijzigd. Maak eerst een back-up voordat u terugdraait.',
  backupAndRollbackBtn: 'Back-up en terugdraaien',
  cancelBtn: 'Annuleren',
  backupSaved: 'Veiligheidsback-up opgeslagen.',
  dismissBtn: 'Sluiten',
}

const PL: AiCheckpointStrings = {
  ...EN,
  regionLabel: 'Punkty kontrolne AI',
  barTitle: (n) => `Punkty kontrolne AI: ${n}`,
  diffBtn: 'Diff',
  hideDiffBtn: 'Ukryj diff',
  rollbackBtn: 'Cofnij',
  rollingBack: 'Cofanie...',
  restoredBadge: 'Przywrócono',
  conflictBadge: 'Konflikt',
  conflictTitle: 'Wykryto zewnętrzną zmianę',
  conflictDesc: 'Plik został zmieniony poza AI. Utwórz kopię zapasową przed cofnięciem.',
  backupAndRollbackBtn: 'Kopia i cofnij',
  cancelBtn: 'Anuluj',
  backupSaved: 'Zapisano kopię bezpieczeństwa.',
  dismissBtn: 'Zamknij',
}

const CS: AiCheckpointStrings = {
  ...EN,
  regionLabel: 'Kontrolní body AI',
  barTitle: (n) => `Kontrolní body AI: ${n}`,
  diffBtn: 'Diff',
  hideDiffBtn: 'Skrýt diff',
  rollbackBtn: 'Vrátit zpět',
  rollingBack: 'Vracení...',
  restoredBadge: 'Obnoveno',
  conflictBadge: 'Konflikt',
  conflictTitle: 'Zjištěna externí úprava',
  conflictDesc: 'Soubor byl změněn mimo AI. Před vrácením vytvořte záložní kopii.',
  backupAndRollbackBtn: 'Záloha a vrátit',
  cancelBtn: 'Zrušit',
  backupSaved: 'Bezpečnostní záloha uložena.',
  dismissBtn: 'Zavřít',
}

const TH: AiCheckpointStrings = {
  ...EN,
  regionLabel: 'จุดตรวจการแก้ไข AI',
  barTitle: (n) => `จุดตรวจ AI ${n} รายการ`,
  diffBtn: 'ดูส่วนต่าง',
  hideDiffBtn: 'ซ่อนส่วนต่าง',
  rollbackBtn: 'ย้อนกลับ',
  rollingBack: 'กำลังย้อนกลับ...',
  restoredBadge: 'คืนค่าแล้ว',
  conflictBadge: 'ขัดแย้ง',
  conflictTitle: 'พบการแก้ไขจากภายนอก',
  conflictDesc: 'ไฟล์นี้ถูกแก้ไขภายนอกรอบ AI กรุณาสำรองข้อมูลก่อนย้อนกลับ',
  backupAndRollbackBtn: 'สำรองและย้อนกลับ',
  cancelBtn: 'ยกเลิก',
  backupSaved: 'บันทึกข้อมูลสำรองแล้ว',
  dismissBtn: 'ปิด',
}

const VI: AiCheckpointStrings = {
  ...EN,
  regionLabel: 'Điểm kiểm tra chỉnh sửa AI',
  barTitle: (n) => `${n} điểm kiểm tra AI`,
  diffBtn: 'Khác biệt',
  hideDiffBtn: 'Ẩn khác biệt',
  rollbackBtn: 'Hoàn tác',
  rollingBack: 'Đang hoàn tác...',
  restoredBadge: 'Đã khôi phục',
  conflictBadge: 'Xung đột',
  conflictTitle: 'Phát hiện chỉnh sửa bên ngoài',
  conflictDesc: 'Tệp này đã thay đổi bên ngoài lượt AI. Hãy tạo bản sao lưu trước khi hoàn tác.',
  backupAndRollbackBtn: 'Sao lưu & Hoàn tác',
  cancelBtn: 'Hủy',
  backupSaved: 'Đã lưu bản sao lưu an toàn.',
  dismissBtn: 'Đóng',
}

const ID: AiCheckpointStrings = {
  ...EN,
  regionLabel: 'Titik pemeriksaan edit AI',
  barTitle: (n) => `${n} checkpoint AI`,
  diffBtn: 'Diff',
  hideDiffBtn: 'Sembunyikan diff',
  rollbackBtn: 'Kembalikan',
  rollingBack: 'Mengembalikan...',
  restoredBadge: 'Dipulihkan',
  conflictBadge: 'Konflik',
  conflictTitle: 'Perubahan eksternal terdeteksi',
  conflictDesc: 'File ini diubah di luar giliran AI. Buat cadangan keamanan sebelum memulihkan.',
  backupAndRollbackBtn: 'Cadangkan & Kembalikan',
  cancelBtn: 'Batal',
  backupSaved: 'Cadangan keamanan tersimpan.',
  dismissBtn: 'Tutup',
}

const MS: AiCheckpointStrings = {
  ...EN,
  regionLabel: 'Titik semakan suntingan AI',
  barTitle: (n) => `${n} titik semakan AI`,
  diffBtn: 'Beza',
  hideDiffBtn: 'Sembunyi beza',
  rollbackBtn: 'Undur',
  rollingBack: 'Mengundur...',
  restoredBadge: 'Dipulihkan',
  conflictBadge: 'Konflik',
  conflictTitle: 'Suntingan luaran dikesan',
  conflictDesc: 'Fail ini diubah di luar giliran AI. Cipta sandaran keselamatan dahulu.',
  backupAndRollbackBtn: 'Sandar & Undur',
  cancelBtn: 'Batal',
  backupSaved: 'Sandaran keselamatan disimpan.',
  dismissBtn: 'Tutup',
}

/** Strictly 21 shell locales (zero tr / hu). */
export const AI_CHECKPOINT_STRINGS: Record<Lang, AiCheckpointStrings> = {
  ar: AR,
  cs: CS,
  de: DE,
  en: EN,
  es: ES,
  fr: FR,
  he: HE,
  hi: HI,
  id: ID,
  it: IT,
  ja: JA,
  ko: KO,
  ms: MS,
  nl: NL,
  pl: PL,
  pt: PT,
  ru: RU,
  th: TH,
  vi: VI,
  'zh-TW': ZH_TW,
  zh: ZH,
}

export function getAiCheckpointStrings(lang: string | undefined): AiCheckpointStrings {
  if (lang && Object.prototype.hasOwnProperty.call(AI_CHECKPOINT_STRINGS, lang)) {
    return AI_CHECKPOINT_STRINGS[lang as Lang]
  }
  if (lang?.startsWith('zh')) return ZH
  return EN
}
