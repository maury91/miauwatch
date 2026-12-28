import type { UserDto } from '@miauwatch/backend';
import { configureStore } from '@reduxjs/toolkit';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface PickerProps {
  focusUserId: string | null;
  onSignIn: () => void;
  onCreate: () => void;
}
interface LoginProps {
  onSignedIn?: (session: string) => void;
  onCancel?: () => void;
}
interface EditorProps {
  onDone: (userId: string, session?: string) => void;
  onCancel: () => void;
}
interface InvitationProps {
  onAccepted: (accepted: { session: string; userId: string }) => void;
  onLeave: () => void;
}
const pages = vi.hoisted(() => ({
  invitation: null as unknown,
  picker: null as unknown,
  login: null as unknown,
  editor: null as unknown,
}));
const picker = () => pages.picker as PickerProps;
const login = () => pages.login as LoginProps;
const editor = () => pages.editor as EditorProps;
const invitation = () => pages.invitation as InvitationProps;

vi.mock('@app/hooks/useAppState', async () => {
  const { useAppSelector } = await import('@store');
  const { selectHasSessions, selectIsAuthenticated } = await import('@store/slices/auth');
  return {
    useAppState: () => {
      const authenticated = useAppSelector(selectIsAuthenticated);
      const hasSessions = useAppSelector(selectHasSessions);
      return authenticated ? 'home' : hasSessions ? 'profiles' : 'login';
    },
  };
});
vi.mock('@app/shell/IntroAnimation', () => ({ IntroAnimation: () => null }));
vi.mock('@features/profiles/avatar/useMissingProfilePictures', () => ({
  useMissingProfilePictures: () => undefined,
}));
vi.mock('@shared/brand/logo/Logo', () => ({ Logo: () => null }));
vi.mock('framer-motion', () => ({
  AnimatePresence: ({ children }: { children: ReactNode }) => children,
  MotionConfig: ({ children }: { children: ReactNode }) => children,
  motion: new Proxy({}, { get: () => 'div' }),
}));
vi.mock('@pages/home/HomePage', () => ({ default: () => <main data-testid="home-page" /> }));
vi.mock('@pages/links/InvitationPage', () => ({
  default: (props: unknown) => {
    pages.invitation = props;
    return <main data-testid="invitation" />;
  },
}));
vi.mock('@pages/login/LoginPage', () => ({
  default: (props: unknown) => {
    pages.login = props;
    return <main data-testid="login-page" />;
  },
}));
vi.mock('@pages/profiles/WhosWatchingPage', () => ({
  default: (props: unknown) => {
    pages.picker = props;
    return <main data-testid="picker" />;
  },
}));
vi.mock('@pages/profiles/ProfileEditorPage', () => ({
  default: (props: unknown) => {
    pages.editor = props;
    return <main data-testid="editor" />;
  },
}));

import { appStateSlice } from '@store/slices/appState';
import {
  addSession,
  authSlice,
  selectProfiles,
  sessionRemoved,
  setSession,
} from '@store/slices/auth';

import { AppShell } from './AppShell';
import { type AppRoute, getRouteSnapshot, navigate } from './router';

const profile = (session: string, id: string, role: 'admin' | 'user' = 'user') => ({
  session,
  user: { id, email: `${id}@example.com`, displayName: id, role } as UserDto,
});
const admin = profile('admin-session', 'admin', 'admin');
const alex = profile('alex-session', 'alex');
const sam = profile('sam-session', 'sam');

/** The app at Who's watching, at startup, over `route`. */
const setupTest = async (sessions = [admin, alex], route: AppRoute = { type: 'profiles' }) => {
  navigate(route);
  const store = renderAt(sessions);
  // The centred logo paints first
  await screen.findByTestId('picker');
  return store;
};

const renderAt = (sessions: ReturnType<typeof profile>[]) => {
  const store = configureStore({
    reducer: { appState: appStateSlice.reducer, auth: authSlice.reducer },
  });
  sessions.forEach(session => store.dispatch(addSession(session)));
  render(<AppShell />, {
    wrapper: ({ children }) => <Provider store={store}>{children}</Provider>,
  });
  return store;
};

describe('AppShell adding a profile', () => {
  beforeEach(() => {
    navigate({ type: 'home' });
  });
  afterEach(cleanup);

  it('signs an account in next to the others and starts watching as it', async () => {
    const store = await setupTest([alex]);
    act(() => picker().onSignIn());
    expect(screen.getByTestId('login-page')).toBeInTheDocument();

    act(() => {
      store.dispatch(addSession(sam));
    });
    // Still the sign-in page until it reports back, not Who's watching
    expect(screen.getByTestId('login-page')).toBeInTheDocument();
    act(() => login().onSignedIn?.(sam.session));

    expect(store.getState().auth.currentSessionId).toBe(sam.session);
    expect(selectProfiles(store.getState())).toEqual([alex, sam]);
    expect(getRouteSnapshot()).toEqual({ type: 'home' });
  });

  it('signs in another account while a non-admin profile is watching', async () => {
    const store = await setupTest([alex]);
    act(() => {
      store.dispatch(setSession(alex.session));
    });
    act(() => picker().onSignIn());
    // The sign-in form, which stays: being signed in already does not send Alex back
    expect(await screen.findByTestId('login-page')).toBeInTheDocument();
    expect(getRouteSnapshot()).toEqual({ type: 'signInProfile' });
    expect(store.getState().auth.currentUser?.id).toBe('alex');

    act(() => {
      store.dispatch(addSession(sam));
      login().onSignedIn?.(sam.session);
    });
    expect(store.getState().auth.currentUser?.id).toBe('sam');
    expect(selectProfiles(store.getState())).toEqual([alex, sam]);
    expect(getRouteSnapshot()).toEqual({ type: 'home' });
  });

  it('keeps one profile when its account signs in again', async () => {
    const store = await setupTest([admin, alex]);
    act(() => picker().onSignIn());
    act(() => {
      store.dispatch(addSession({ ...alex, session: 'alex-again' }));
    });
    act(() => login().onSignedIn?.('alex-again'));

    expect(selectProfiles(store.getState()).map(({ user }) => user.id)).toEqual(['admin', 'alex']);
    expect(store.getState().auth.currentUser?.id).toBe('alex');
  });

  it('starts watching as a profile just created', async () => {
    const store = await setupTest();
    act(() => picker().onCreate());
    expect(screen.getByTestId('editor')).toBeInTheDocument();
    act(() => {
      store.dispatch(addSession(sam));
    });
    act(() => editor().onDone('sam', sam.session));
    expect(store.getState().auth.currentSessionId).toBe(sam.session);
    expect(getRouteSnapshot()).toEqual({ type: 'home' });
  });

  it('returns to Add profile when cancelled, and a late sign-in does not switch', async () => {
    const store = await setupTest();
    act(() => picker().onSignIn());
    const { onSignedIn, onCancel } = login();
    act(() => onCancel?.());
    await waitFor(() => expect(screen.getByTestId('picker')).toBeInTheDocument());
    expect(picker().focusUserId).toBe('add');

    act(() => {
      store.dispatch(addSession(sam));
      onSignedIn?.(sam.session);
    });
    expect(store.getState().auth.currentSessionId).toBeNull();
    expect(screen.getByTestId('picker')).toBeInTheDocument();
  });

  it('starts watching as an invited profile, whose Plushie comes first', async () => {
    navigate({ type: 'invitation', token: 'token' });
    const store = renderAt([alex]);
    await screen.findByTestId('invitation');
    act(() => {
      store.dispatch(addSession(sam));
      invitation().onAccepted({ session: sam.session, userId: 'sam' });
    });
    expect(store.getState().auth.currentSessionId).toBe(sam.session);
    expect(getRouteSnapshot()).toEqual({ type: 'editProfile', userId: 'sam' });
  });

  it('does not switch to an invited profile once the invitation was left', async () => {
    navigate({ type: 'invitation', token: 'token' });
    const store = renderAt([alex]);
    await screen.findByTestId('invitation');
    const { onAccepted, onLeave } = invitation();
    act(() => onLeave());
    act(() => {
      store.dispatch(addSession(sam));
      onAccepted({ session: sam.session, userId: 'sam' });
    });
    expect(store.getState().auth.currentSessionId).toBeNull();
    expect(getRouteSnapshot()).toEqual({ type: 'home' });
    expect(selectProfiles(store.getState())).toEqual([alex, sam]);
  });

  it('returns to the page Who’s watching was opened over at startup', async () => {
    const movie: AppRoute = { type: 'movieDetails', mediaId: 7 };
    const store = await setupTest([alex], movie);
    act(() => picker().onSignIn());
    act(() => {
      store.dispatch(addSession(sam));
      login().onSignedIn?.(sam.session);
    });
    await waitFor(() => expect(getRouteSnapshot()).toEqual(movie));
  });

  it('falls back to signing in when the admin session is refused', async () => {
    const store = await setupTest();
    act(() => picker().onCreate());
    act(() => {
      store.dispatch(sessionRemoved(admin.session));
    });
    await waitFor(() => expect(screen.getByTestId('login-page')).toBeInTheDocument());
    expect(getRouteSnapshot()).toEqual({ type: 'signInProfile' });

    // Cancel still leads to Who's watching, not back to the editor
    act(() => login().onCancel?.());
    await waitFor(() => expect(screen.getByTestId('picker')).toBeInTheDocument());
  });

  it('stays in the app when cancelling a sign-in whose address was opened directly', async () => {
    // No parent on this history entry: what comes before it is another site
    navigate({ type: 'newProfile' });
    window.history.replaceState(null, '');
    const back = vi.spyOn(window.history, 'back');
    renderAt([alex]);
    await screen.findByTestId('login-page');
    expect(getRouteSnapshot()).toEqual({ type: 'signInProfile' });

    act(() => login().onCancel?.());
    expect(back).not.toHaveBeenCalled();
    expect(getRouteSnapshot()).toEqual({ type: 'profiles' });
    expect(screen.getByTestId('picker')).toBeInTheDocument();
    back.mockRestore();
  });
});
