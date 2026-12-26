import { Link, NavLink, Outlet } from 'react-router-dom';
import { useSession } from '../lib/session';

export function Layout() {
  const { user, logout } = useSession();
  const link = 'inline-flex min-h-11 items-center px-2 font-semibold hover:underline';
  return (
    <>
      <a href="#main" className="sr-only z-50 bg-flood px-4 py-3 font-semibold focus:not-sr-only focus:fixed focus:top-2 focus:left-2">Skip to the match</a>
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex h-14 max-w-[80rem] items-center justify-between px-4 lg:px-6">
          <Link to="/" className="font-board text-2xl font-extrabold">Krikbuzz Live</Link>
          <nav aria-label="Main" className="-mr-2 flex items-center text-[0.95rem]">
            {user?.role === 'admin' && <NavLink to="/admin" className={link}>Admin</NavLink>}
            {user ? <><span className="hidden max-w-40 truncate px-2 text-muted sm:inline">{user.name}</span><button className={link} onClick={logout}>Log out</button></>
              : <><NavLink to="/login" className={link}>Log in</NavLink><NavLink to="/signup" className={link}>Sign up</NavLink></>}
          </nav>
        </div>
      </header>
      <main id="main" tabIndex={-1} className="outline-none"><Outlet /></main>
    </>
  );
}
