import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {BrowserRouter,Navigate,Outlet,Route,Routes} from 'react-router-dom';
import {SessionProvider,useSession} from './lib/session.tsx';
import {ScopeProvider} from './lib/scope.tsx';
import {Shell} from './components/Shell.tsx';
import {PageMessage} from './components/common.tsx';
import {Login} from './routes/Login.tsx';
import {Workspaces} from './routes/Workspaces.tsx';
import {Runs} from './routes/Runs.tsx';
import {RunDetail} from './routes/RunDetail.tsx';
import {Recoveries} from './routes/Recoveries.tsx';
import {Connection} from './routes/Connection.tsx';
import './styles.css';
const client=new QueryClient({defaultOptions:{queries:{retry:false,staleTime:5000,refetchOnWindowFocus:true},mutations:{retry:false}}});
function Protected(){const s=useSession();if(s.loading)return <PageMessage title="Connecting to RelayOps" description="Checking your session." busy/>;if(!s.session&&s.error)return <PageMessage title="Session check unavailable" description="Check your network before continuing." actionLabel="Retry" onAction={s.refresh}/>;return s.session?<Outlet/>:<Navigate to="/login" replace/>;}
function Workspace(){return <ScopeProvider><Shell><Outlet/></Shell></ScopeProvider>;}
function App(){return <Routes><Route path="/login" element={<Login/>}/><Route element={<Protected/>}><Route index element={<Navigate to="/workspaces" replace/>}/><Route path="/workspaces" element={<Workspaces/>}/><Route path="/i/:installationId/r/:repoId" element={<Workspace/>}><Route index element={<Navigate to="runs" replace/>}/><Route path="runs" element={<Runs/>}/><Route path="runs/:runId" element={<RunDetail/>}/><Route path="recoveries" element={<Recoveries/>}/><Route path="connection" element={<Connection/>}/><Route path="*" element={<Navigate to="runs" replace/>}/></Route><Route path="*" element={<Navigate to="/workspaces" replace/>}/></Route></Routes>;}
createRoot(document.getElementById('root')!).render(<React.StrictMode><QueryClientProvider client={client}><BrowserRouter><SessionProvider><App/></SessionProvider></BrowserRouter></QueryClientProvider></React.StrictMode>);
