import { redirect } from 'next/navigation';
import CalendarPreviewPage from '../page';

jest.mock('next/navigation', () => ({
    redirect: jest.fn(() => { throw new Error('NEXT_REDIRECT'); }),
}));
jest.mock('@/components/views/CalendarView', () => ({
    CalendarView: () => { throw new Error('The preview must never mount a live calendar'); },
}));

describe('legacy calendar preview isolation', () => {
    it('redirects before rendering sample controls or loading athlete data', () => {
        const originalFetch = global.fetch;
        const fetchMock = jest.fn();
        global.fetch = fetchMock;
        try {
            expect(() => CalendarPreviewPage()).toThrow('NEXT_REDIRECT');
            expect(redirect).toHaveBeenCalledWith('/calendar');
            expect(fetchMock).not.toHaveBeenCalled();
        } finally {
            global.fetch = originalFetch;
        }
    });
});
