import { useCallback, useRef, useState } from 'react';

/**
 * Busy flags reported by the child panels of the account / workspace page.
 *
 * Each flag is mirrored into a ref (read synchronously by background refreshes and selection
 * guards) and into state (read during render). Panels that can hold unsaved work also update the
 * outer navigation lock through `onMapDraftLockChange`.
 */
export function useEnvironmentChildBusy(onMapDraftLockChange: (locked: boolean) => void) {
  const [membersBusy, setMembersBusy] = useState(false);
  const [teamBusy, setTeamBusy] = useState(false);
  const [routePermsBusy, setRoutePermsBusy] = useState(false);
  const [directoryBusy, setDirectoryBusy] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false);
  const [joinBusy, setJoinBusy] = useState(false);
  const [venueBusy, setVenueBusy] = useState(false);
  const [demandBusy, setDemandBusy] = useState(false);
  const [fixtureBusy, setFixtureBusy] = useState(false);
  const [accessBusy, setAccessBusy] = useState(false);
  const [calendarBusy, setCalendarBusy] = useState(false);
  const [superAdminBusy, setSuperAdminBusy] = useState(false);
  const childBusy = useRef({ members: false, team: false, routePerms: false, directory: false, profile: false, join: false, venue: false, demand: false, fixture: false, access: false, calendar: false, superAdmin: false });
  const mapEditorLocked = useRef(false);
  const [mapDraftLocked, setMapDraftLocked] = useState(false);

  const updateNavigationLock = useCallback(() => {
    const { venue, demand, fixture, access, calendar, team, routePerms, directory, profile, superAdmin } = childBusy.current;
    onMapDraftLockChange(mapEditorLocked.current || venue || demand || fixture || access || calendar || team || routePerms || directory || profile || superAdmin);
  }, [onMapDraftLockChange]);
  const onMapEditorLock = useCallback((locked: boolean) => {
    mapEditorLocked.current = locked;
    setMapDraftLocked(locked);
    updateNavigationLock();
  }, [updateNavigationLock]);
  const onMembersBusy = useCallback((value: boolean) => { childBusy.current.members = value; setMembersBusy(value); }, []);
  const onTeamBusy = useCallback((value: boolean) => {
    childBusy.current.team = value;
    setTeamBusy(value);
    updateNavigationLock();
  }, [updateNavigationLock]);
  const onRoutePermsBusy = useCallback((value: boolean) => {
    childBusy.current.routePerms = value;
    setRoutePermsBusy(value);
    updateNavigationLock();
  }, [updateNavigationLock]);
  const onDirectoryBusy = useCallback((value: boolean) => {
    childBusy.current.directory = value;
    setDirectoryBusy(value);
    updateNavigationLock();
  }, [updateNavigationLock]);
  const onProfileBusy = useCallback((value: boolean) => {
    childBusy.current.profile = value;
    setProfileBusy(value);
    updateNavigationLock();
  }, [updateNavigationLock]);
  const onJoinBusy = useCallback((value: boolean) => { childBusy.current.join = value; setJoinBusy(value); }, []);
  const onVenueBusy = useCallback((value: boolean) => {
    childBusy.current.venue = value;
    setVenueBusy(value);
    updateNavigationLock();
  }, [updateNavigationLock]);
  const onDemandBusy = useCallback((value: boolean) => {
    childBusy.current.demand = value;
    setDemandBusy(value);
    updateNavigationLock();
  }, [updateNavigationLock]);
  const onFixtureBusy = useCallback((value: boolean) => {
    childBusy.current.fixture = value;
    setFixtureBusy(value);
    updateNavigationLock();
  }, [updateNavigationLock]);
  const onAccessBusy = useCallback((value: boolean) => {
    childBusy.current.access = value;
    setAccessBusy(value);
    updateNavigationLock();
  }, [updateNavigationLock]);
  const onCalendarBusy = useCallback((value: boolean) => {
    childBusy.current.calendar = value;
    setCalendarBusy(value);
    updateNavigationLock();
  }, [updateNavigationLock]);
  const onSuperAdminBusy = useCallback((value: boolean) => {
    childBusy.current.superAdmin = value;
    setSuperAdminBusy(value);
    updateNavigationLock();
  }, [updateNavigationLock]);

  return {
    membersBusy, teamBusy, routePermsBusy, directoryBusy, profileBusy, joinBusy, venueBusy, demandBusy, fixtureBusy,
    accessBusy, calendarBusy, superAdminBusy, mapDraftLocked, childBusy, mapEditorLocked, onMapEditorLock,
    onMembersBusy, onTeamBusy, onRoutePermsBusy, onDirectoryBusy, onProfileBusy, onJoinBusy, onVenueBusy,
    onDemandBusy, onFixtureBusy, onAccessBusy, onCalendarBusy, onSuperAdminBusy,
  };
}
