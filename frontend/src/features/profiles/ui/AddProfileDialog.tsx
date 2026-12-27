import { Button, Dialog, List, ListItem } from '@shared/design-system';
import { useT } from '@shared/i18n';

import SignInIcon from '~icons/mdi/login';
import PlusIcon from '~icons/mdi/plus';

const SIGN_IN_NAV = 'add-profile-sign-in';

export interface AddProfileDialogProps {
  open: boolean;
  onSignIn: () => void;
  onCreate: () => void;
  onDismiss: () => void;
}

/** The two ways an administrator can add a profile: an account that exists, or a new one. */
export function AddProfileDialog({ open, onSignIn, onCreate, onDismiss }: AddProfileDialogProps) {
  const t = useT();
  return (
    <Dialog
      open={open}
      title={t('profiles.add')}
      size="sm"
      initialNavId={SIGN_IN_NAV}
      onDismiss={onDismiss}
      actions={
        <Button navId="add-profile-cancel" onClick={onDismiss}>
          {t('common.cancel')}
        </Button>
      }
    >
      <List label={t('profiles.add')}>
        <ListItem
          navId={SIGN_IN_NAV}
          leading={<SignInIcon />}
          title={t('auth.signIn')}
          description={t('profiles.signInHint')}
          onClick={onSignIn}
        />
        <ListItem
          navId="add-profile-create"
          leading={<PlusIcon />}
          title={t('profiles.create')}
          description={t('profiles.createHint')}
          onClick={onCreate}
        />
      </List>
    </Dialog>
  );
}
