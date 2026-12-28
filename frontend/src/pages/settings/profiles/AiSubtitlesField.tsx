import { Switch } from '@shared/design-system';
import { useT } from '@shared/i18n';

/** Whether a profile may use AI subtitles, whose translations the server's owner pays for. */
export function AiSubtitlesField({
  allowed,
  onChange,
}: {
  allowed: boolean;
  onChange: (allowed: boolean) => void;
}) {
  const t = useT();
  return (
    <Switch
      navId="profile-ai-subtitles"
      label={t('manageProfiles.aiSubtitles')}
      description={t('manageProfiles.aiSubtitlesHint')}
      checked={allowed}
      onCheckedChange={onChange}
    />
  );
}
