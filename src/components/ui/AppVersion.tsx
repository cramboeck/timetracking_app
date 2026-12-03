/** Kleine Versionsanzeige: Git-Stand + Build-Zeit (Tooltip). */
export const APP_VERSION = __APP_VERSION__;

function buildTimeLabel(): string {
  const d = new Date(__BUILD_TIME__);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export const AppVersion = ({ compact = false, className = '' }: { compact?: boolean; className?: string }) => {
  const built = buildTimeLabel();
  return (
    <div
      className={`text-[10px] leading-tight text-gray-400 dark:text-dark-400 select-text tabular-nums ${className}`}
      title={`Version ${APP_VERSION}${built ? ` · gebaut ${built}` : ''}`}
    >
      {compact ? APP_VERSION.slice(0, 7) : <>Version {APP_VERSION}{built && <> · {built}</>}</>}
    </div>
  );
};
