import { redirect } from 'next/navigation';

/** The legacy preview must never present the live athlete calendar as a sample. */
export default function CalendarPreviewPage() {
    redirect('/calendar');
}
