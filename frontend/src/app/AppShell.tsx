import { useAppState } from '@app/hooks/useAppState';
import { useIntroController } from '@app/hooks/useIntroController';
import { useKeyboardClosedAppState } from '@app/hooks/useKeyboardClosedAppState';
import {
  type AppRoute,
  getRouteParent,
  getRouteSnapshot,
  navigate,
  navigateBack,
  useRoute,
} from '@app/router';
import { type AppScreen, resolveScreen } from '@app/screens';
import { IntroAnimation } from '@app/shell/IntroAnimation';
import { VersionBadge } from '@app/shell/VersionBadge';
import { useMissingProfilePictures } from '@features/profiles/avatar/useMissingProfilePictures';
import type { PlayableRef } from '@miauwatch/backend';
import ConfigurationWizardPage from '@pages/config/ConfigurationWizardPage';
import ConfigWizardPage from '@pages/config/ConfigWizardPage';
import SourcesSetupPage from '@pages/config/SourcesSetupPage';
import { selectMediaBoxSizes } from '@pages/home/home-layout';
import HomePage from '@pages/home/HomePage';
import InvitationPage from '@pages/links/InvitationPage';
import PasswordResetPage from '@pages/links/PasswordResetPage';
import LoginPage from '@pages/login/LoginPage';
import MyStoragePage from '@pages/my-storage/MyStoragePage';
import MyProfilePage from '@pages/profile/MyProfilePage';
import ProfileEditorPage from '@pages/profiles/ProfileEditorPage';
import WhosWatchingPage from '@pages/profiles/WhosWatchingPage';
import QrApprovalPage from '@pages/qr/QrApprovalPage';
import SearchPage from '@pages/search/SearchPage';
import DiagnosticsPage from '@pages/settings/DiagnosticsPage';
import ManageProfilesPage from '@pages/settings/ManageProfilesPage';
import SourcesPage from '@pages/settings/SourcesPage';
import StoragePage from '@pages/settings/StoragePage';
import SetupPage from '@pages/setup/SetupPage';
import { Logo, type LogoPosition } from '@shared/brand/logo/Logo';
import { ErrorBoundary } from '@shared/components';
import { builtForTizen } from '@shared/config/constants';
import { useKeyboard } from '@shared/hooks/useKeyboard';
import { useMobileLayout } from '@shared/hooks/useMobileLayout';
import { useAppDispatch, useAppSelector } from '@store';
import { dismissConfigWizard, dismissSourcesPrompt } from '@store/slices/appState';
import {
  selectAdminSession,
  selectCurrentUser,
  selectIsAdmin,
  selectIsAuthenticated,
  selectProfiles,
  setSession,
} from '@store/slices/auth';
import { AnimatePresence, MotionConfig } from 'framer-motion';
import { useCallback, useEffect, useRef, useState } from 'react';

import { MobileFooter } from './shell/MobileFooter';
import { NotFoundScreen } from './shell/NotFoundScreen';
import * as styles from './appShell.css';

/**
 * Replace a route that is not allowed, without mounting its page. With `keepParent` the new page
 * goes back to where the replaced one would have.
 */
function Redirect({ to, keepParent = false }: { to: AppRoute; keepParent?: boolean }) {
  useEffect(() => {
    navigate(to, {
      replace: true,
      parent: keepParent ? getRouteParent() : undefined,
    });
  }, [keepParent, to]);
  return <LoadingContainer />;
}

const HOME: AppRoute = { type: 'home' };
/** Screens with a static logo of their own instead of the shared, moving one. */
const STATIC_LOGO_SCREENS: ReadonlySet<AppScreen['kind']> = new Set([
  'qrApproval',
  'invitation',
  'passwordReset',
  'setup',
  'login',
  'signInProfile',
  'optionalConfig',
  'requiredConfig',
  'sourcesSetup',
]);
const PROFILES: AppRoute = { type: 'profiles' };
const MY_PROFILE: AppRoute = { type: 'myProfile' };
const SIGN_IN_PROFILE: AppRoute = { type: 'signInProfile' };

function LoadingContainer() {
  return <div className={styles.loading} />;
}

export function AppShell() {
  const dispatch = useAppDispatch();
  const route = useRoute();
  const isAuthenticated = useAppSelector(selectIsAuthenticated);
  const isAdmin = useAppSelector(selectIsAdmin);
  const currentUserId = useAppSelector(state => selectCurrentUser(state)?.id);
  const appState = useKeyboardClosedAppState(useAppState());
  const profiles = useAppSelector(selectProfiles);
  const adminSession = useAppSelector(selectAdminSession);
  // Pictures for looks the server generated, once Home is up (not competing with the intro)
  useMissingProfilePictures(profiles, appState === 'home');
  const [configurationWizardActive, setConfigurationWizardActive] = useState(false);
  const [sourcesSetupActive, setSourcesSetupActive] = useState(false);
  /** What Who's watching focuses next: a profile (one just edited) or its `add` tile. */
  const [profileFocus, setProfileFocus] = useState<string | null>(null);
  const homeEligible =
    appState === 'home' &&
    route.type === 'home' &&
    !configurationWizardActive &&
    !sourcesSetupActive;
  /**
   * The shared logo is already centred: it was hidden (it reappears there without moving), or it
   * finished moving there. Picking an admin's profile loads the configuration first, and the logo
   * can reach the centre during that load, before Home's intro waits for it.
   */
  const logoCentredRef = useRef(false);
  const {
    introPhase,
    introHasStarted,
    introReady,
    logoSettled,
    booted,
    hasShownScreen,
    logoRef,
    handleIntroComplete,
    handleIntroReady,
    handleLogoCentered,
    handleLogoSettled,
    handleIntroStart,
    handleHomeHydrated,
  } = useIntroController(appState, homeEligible, logoCentredRef);
  // Home's logo lines up with its cards: their margin follows from the window size alone
  const { margin: homeLeft } = useAppSelector(selectMediaBoxSizes);

  const handleConfigDismiss = useCallback(() => {
    setConfigurationWizardActive(false);
    // The wizard may have opened over sources setup: it doesn't come back by itself (it reopens
    // only while no source is on and the prompt wasn't dismissed)
    setSourcesSetupActive(false);
    dispatch(dismissConfigWizard());
  }, [dispatch]);
  const handleSourcesDismiss = useCallback(() => {
    setSourcesSetupActive(false);
    dispatch(dismissSourcesPrompt());
  }, [dispatch]);
  const backTo = (parent: AppRoute) => () => navigateBack(parent);
  /** Open a way to add a profile; Who's watching focuses its tile again if that is cancelled. */
  const addProfile = (to: AppRoute) => {
    setProfileFocus('add');
    navigate(to);
  };
  // At startup Who's watching shows over any route, so that route is the parent, not `profiles`
  const cancelAddProfile = () => navigateBack(getRouteParent() ?? PROFILES);
  /** A profile was added: it starts watching at once, where Who's watching was about to lead. */
  const enterAddedProfile = (session: string) => {
    // Cancelled while the request was under way: the profile joins the list without switching
    const { type } = getRouteSnapshot();
    if (type !== 'signInProfile' && type !== 'newProfile') return;
    setProfileFocus(null);
    dispatch(setSession(session));
    const parent = getRouteParent();
    if (!parent || parent.type === 'profiles') navigate(HOME, { replace: true });
    else navigateBack(parent);
  };

  /** Leave a link's page for the app; Back doesn't return to it. */
  const leaveLink = () => navigate(HOME, { replace: true, parent: null });
  /**
   * Someone accepted an invitation: they choose their Plushie, then see My profile, then Home. Each
   * is the page behind the one before, so going back moves on, and leaving halfway is fine.
   */
  const welcomeInvited = ({ session, userId }: { session: string; userId: string }) => {
    // Left while the request was under way: the profile joins the list without switching
    if (getRouteSnapshot().type !== 'invitation') return;
    dispatch(setSession(session));
    leaveLink();
    navigate(MY_PROFILE);
    navigate({ type: 'editProfile', userId });
  };

  // The remote's Search key opens search from anywhere once signed in.
  useKeyboard({
    enabled: appState === 'home',
    onSearch: () => {
      if (getRouteSnapshot().type !== 'search') navigate({ type: 'search' });
      return true;
    },
  });

  useEffect(() => {
    if (appState === 'config_wizard' && isAuthenticated && isAdmin) {
      setConfigurationWizardActive(true);
    } else if (!isAuthenticated || !isAdmin) {
      setConfigurationWizardActive(false);
    }
  }, [appState, isAdmin, isAuthenticated]);
  // Opened once no source is on (not over the wizard, which asks itself), and kept until
  // dismissed: turning a source on must not take the page away
  useEffect(() => {
    if (appState === 'sources_setup' && !configurationWizardActive) setSourcesSetupActive(true);
    else if (!isAuthenticated || !isAdmin) setSourcesSetupActive(false);
  }, [appState, configurationWizardActive, isAdmin, isAuthenticated]);

  const screen = resolveScreen({
    route,
    appState,
    booted,
    homeEligible,
    requiredConfigActive: configurationWizardActive,
    sourcesSetupActive,
    isAdmin,
  });
  // The shared logo belongs to the signed-in pages and moves between them. It starts centred
  // (pulsing while loading); sign-in, setup and the configuration wizard draw their own, static.
  const logoPosition: LogoPosition =
    homeEligible && introPhase !== 'complete'
      ? introPhase === 'playing' && introHasStarted
        ? 'home'
        : 'intro'
      : screen.kind === 'loading'
        ? 'intro'
        : STATIC_LOGO_SCREENS.has(screen.kind)
          ? 'none'
          : screen.kind === 'media' || screen.kind === 'notFound'
            ? route.type === 'movieDetails' || route.type === 'showDetails'
              ? 'details'
              : 'home'
            : screen.kind === 'redirect' && screen.to.type === 'home'
              ? 'home'
              : 'inner';
  useEffect(() => {
    if (logoPosition === 'none') logoCentredRef.current = true;
    else if (logoPosition !== 'intro') logoCentredRef.current = false;
  }, [logoPosition]);
  const handleLogoMoved = () => {
    if (logoPosition === 'intro') logoCentredRef.current = true;
    handleLogoCentered();
  };
  // The loading logo is an element of its own: when the app opens on a page, that page's logo
  // takes its place rather than sliding there from the centre. From then on one logo moves between
  // pages, and to the centre for Home's intro (after choosing a profile, say).
  // Recorded once committed: a discarded render must not retire the loading logo
  const [leftLoadingLogo, setLeftLoadingLogo] = useState(false);
  useEffect(() => {
    if (logoPosition !== 'intro') setLeftLoadingLogo(true);
  }, [logoPosition]);
  const logoElement = leftLoadingLogo || logoPosition !== 'intro' ? 'page' : 'loading';
  const logoMotionDisabled =
    (!booted && !homeEligible) || !hasShownScreen || (homeEligible && introPhase === 'playing');
  const showSharedLogo = !(homeEligible && introPhase === 'playing' && !introHasStarted);
  // The centred logo pulses until the app knows where to go; the intro then takes over.
  const logoPulsing =
    logoPosition === 'intro' && !(homeEligible && (introReady || introPhase === 'playing'));

  const mobile = useMobileLayout();
  const footer =
    mobile &&
    isAuthenticated &&
    // The player takes the whole screen
    route.type !== 'moviePlayer' &&
    route.type !== 'episodePlayer' &&
    [
      'media',
      'configuration',
      'storage',
      'diagnostics',
      'sources',
      'manageProfiles',
      'search',
      'myProfile',
      'myStorage',
      'editProfile',
      'newProfile',
      'notFound',
    ].includes(screen.kind) &&
    (!homeEligible || introPhase === 'complete');
  const renderPage = () => {
    switch (screen.kind) {
      case 'qrApproval':
        return <QrApprovalPage key="qr-approval" approvalToken={screen.approvalToken} />;
      case 'invitation':
        return (
          <InvitationPage
            key={`invitation-${screen.token}`}
            token={screen.token}
            onAccepted={welcomeInvited}
            onLeave={leaveLink}
          />
        );
      case 'passwordReset':
        return (
          <PasswordResetPage
            key={`password-reset-${screen.token}`}
            token={screen.token}
            onLeave={leaveLink}
          />
        );
      // Pages fade in once the logo starts moving to them; Home mounts at once behind the intro.
      case 'loading':
        return <LoadingContainer key="loading" />;
      case 'setup':
        return <SetupPage key="setup" />;
      case 'login':
        return <LoginPage key="login" />;
      case 'whosWatching':
        return (
          <WhosWatchingPage
            key="whos-watching"
            focusUserId={profileFocus}
            onSelect={profile => {
              setProfileFocus(null);
              dispatch(setSession(profile.session));
              if (!screen.startup) navigateBack(HOME);
              else if (route.type === 'profiles') navigate(HOME, { replace: true });
            }}
            onEdit={profile => {
              setProfileFocus(profile.user.id);
              navigate({ type: 'editProfile', userId: profile.user.id });
            }}
            onSignIn={() => addProfile(SIGN_IN_PROFILE)}
            onCreate={() => addProfile({ type: 'newProfile' })}
            onBack={
              screen.startup
                ? undefined
                : () => {
                    setProfileFocus(null);
                    navigateBack(HOME);
                  }
            }
          />
        );
      case 'newProfile':
        // Only administrators create accounts. Without one (or once its session is refused),
        // signing in is what is left
        if (!adminSession) return <Redirect key="redirect" to={SIGN_IN_PROFILE} keepParent />;
        return (
          <ProfileEditorPage
            key="new-profile"
            onDone={(_userId, session) => {
              if (session) enterAddedProfile(session);
            }}
            onCancel={cancelAddProfile}
          />
        );
      case 'signInProfile':
        return (
          <LoginPage
            key="sign-in-profile"
            onSignedIn={enterAddedProfile}
            onCancel={cancelAddProfile}
          />
        );
      case 'editProfile': {
        const profile = profiles.find(({ user }) => user.id === screen.userId);
        if (!profile) return <Redirect key="redirect" to={PROFILES} />;
        // Back to where it was opened from: Home's profile panel, My profile (which also follows
        // an accepted invitation) or Who's watching
        const parent = getRouteParent()?.type;
        const editParent =
          parent === 'home' ? HOME : parent === 'myProfile' ? MY_PROFILE : PROFILES;
        return (
          <ProfileEditorPage
            key={`edit-profile-${profile.user.id}`}
            profile={profile}
            onDone={() => navigateBack(editParent)}
            onCancel={() => navigateBack(editParent)}
          />
        );
      }
      case 'optionalConfig':
        return <ConfigWizardPage key="config" onDismiss={handleConfigDismiss} staticLogo />;
      case 'requiredConfig':
        return (
          <ConfigurationWizardPage
            key="config-wizard"
            onDismiss={handleConfigDismiss}
            onSourcesChosen={() => dispatch(dismissSourcesPrompt())}
          />
        );
      case 'sourcesSetup':
        return <SourcesSetupPage key="sources-setup" onDismiss={handleSourcesDismiss} />;
      case 'configuration':
        return <ConfigWizardPage key="route-configuration" onDismiss={backTo(HOME)} />;
      case 'storage':
        return <StoragePage key="route-storage" onDismiss={backTo(HOME)} />;
      case 'diagnostics':
        return <DiagnosticsPage key="route-diagnostics" onDismiss={backTo(HOME)} />;
      case 'sources':
        return <SourcesPage key="route-sources" onDismiss={backTo(HOME)} />;
      case 'manageProfiles':
        return <ManageProfilesPage key="route-manage-profiles" onDismiss={backTo(HOME)} />;
      case 'search':
        return <SearchPage key="search" onDismiss={backTo({ type: 'home' })} />;
      case 'myProfile':
        return (
          <MyProfilePage
            key="my-profile"
            onDismiss={backTo(HOME)}
            onEdit={() => {
              if (currentUserId) navigate({ type: 'editProfile', userId: currentUserId });
            }}
            onOpenStorage={() => navigate({ type: 'myStorage' })}
          />
        );
      case 'myStorage':
        return (
          <MyStoragePage
            key="my-storage"
            // Also opened from a title's page, or a notification
            onDismiss={() => navigateBack(getRouteParent() ?? MY_PROFILE)}
            onOpenTitle={(playable: PlayableRef) =>
              navigate(
                playable.kind === 'movie'
                  ? { type: 'movieDetails', mediaId: playable.mediaId }
                  : { type: 'showDetails', mediaId: playable.showMediaId }
              )
            }
          />
        );
      case 'redirect':
        return <Redirect key="redirect" to={screen.to} />;
      case 'notFound':
        return <NotFoundScreen key="not-found" />;
      case 'media': {
        const homeInteractive = route.type === 'home' && introPhase === 'complete';
        const homeVisible = route.type === 'home' && (homeEligible || homeInteractive);
        return (
          <div
            key="home"
            aria-hidden={route.type === 'home' && !homeInteractive}
            inert={route.type === 'home' && !homeInteractive}
            style={{ visibility: route.type === 'home' && !homeVisible ? 'hidden' : 'visible' }}
          >
            <HomePage
              route={route}
              interactive={route.type === 'home' ? homeInteractive : true}
              onHydrated={handleHomeHydrated}
            />
          </div>
        );
      }
    }
  };

  return (
    <ErrorBoundary>
      <div
        className={styles.layout}
        data-mobile={mobile || undefined}
        data-footer={footer || undefined}
        data-no-back={(screen.kind === 'whosWatching' && screen.startup) || undefined}
      >
        <Logo
          key={logoElement}
          position={logoPosition}
          homeLeft={homeLeft}
          disableMotion={logoMotionDisabled}
          visible={showSharedLogo}
          aboveIntro={homeEligible && (introPhase === 'pending' || introPhase === 'centering')}
          pulsing={logoPulsing}
          onPulseSettled={handleLogoSettled}
          onPositionTransitionEnd={handleLogoMoved}
        />
        <MotionConfig transition={{ duration: 0.5 }}>
          <AnimatePresence initial={false} mode="wait">
            {renderPage()}
          </AnimatePresence>
        </MotionConfig>
        {footer && <MobileFooter route={route} />}
      </div>
      {/* Home, details and player (`media`) stay chrome-free; the intro and redirects show nothing. */}
      {!footer && !['media', 'loading', 'redirect'].includes(screen.kind) && <VersionBadge />}
      {homeEligible && introPhase !== 'complete' && (
        <IntroAnimation
          ref={logoRef}
          // No blur on the TV
          lowResourceAnimation={builtForTizen}
          // On the TV the wordmark shows, under the identical settled logo, before the intro
          // starts: painting it on the first frame stalled it for about 250 ms
          logoVisible={introPhase === 'playing' || (builtForTizen && logoSettled)}
          onStart={handleIntroStart}
          onReady={handleIntroReady}
          onComplete={handleIntroComplete}
        />
      )}
    </ErrorBoundary>
  );
}

export default AppShell;
