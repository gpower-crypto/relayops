import {render,screen,cleanup} from '@testing-library/react';
import {afterEach,expect,it} from 'vitest';
import {StatusLabel} from './common.tsx';
afterEach(cleanup);
it('expresses failure and uncertainty as text, not color alone',()=>{render(<><StatusLabel status="completed" conclusion="failure"/><StatusLabel status="blocked_unknown"/></>);expect(screen.getByText(/Failure/)).toBeTruthy();expect(screen.getByText(/Blocked unknown/)).toBeTruthy();});
