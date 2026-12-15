/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SelectionProvider } from '../../MassEdit/SelectionOverlay';
import { PlanKeyboardShortcuts } from '../PlanKeyboardShortcuts';

function setup() {
    const onCopy = jest.fn();
    const onPaste = jest.fn();
    render(
        <QueryClientProvider client={new QueryClient()}>
            <SelectionProvider workouts={[]}>
                <PlanKeyboardShortcuts goalId="goal" workouts={[]} onCopy={onCopy} onPaste={onPaste} />
                <input />
                <textarea />
                <select />
                <div contentEditable suppressContentEditableWarning><span>Editing</span></div>
                <p>Selected text</p>
            </SelectionProvider>
        </QueryClientProvider>,
    );
    return { onCopy, onPaste };
}

it('handles plan copy, merge and replace shortcuts', () => {
    const { onCopy, onPaste } = setup();
    expect(fireEvent.keyDown(window, { key: 'c', ctrlKey: true })).toBe(false);
    fireEvent.keyDown(window, { key: 'v', metaKey: true });
    fireEvent.keyDown(window, { key: 'V', ctrlKey: true, shiftKey: true });
    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(onPaste.mock.calls).toEqual([[false], [true]]);
});

it('leaves native clipboard events alone in editors and with a text selection', () => {
    const { onCopy, onPaste } = setup();
    for (const target of [...screen.getAllByRole('textbox'), screen.getByRole('combobox'), screen.getByText('Editing')]) {
        expect(fireEvent.keyDown(target, { key: 'c', ctrlKey: true })).toBe(true);
        expect(fireEvent.keyDown(target, { key: 'v', metaKey: true })).toBe(true);
    }
    const selection = window.getSelection()!;
    selection.selectAllChildren(screen.getByText('Selected text'));
    expect(fireEvent.keyDown(window, { key: 'c', ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(window, { key: 'v', ctrlKey: true })).toBe(true);
    selection.removeAllRanges();
    expect(onCopy).not.toHaveBeenCalled();
    expect(onPaste).not.toHaveBeenCalled();
});
