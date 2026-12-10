/**
 * @jest-environment jsdom
 *
 * react-markdown is ESM-only, so the renderer is stubbed. The stub records the
 * options it is given and exposes the element mapping, which is what carries
 * the styling and the link attributes.
 */

import type { ReactElement } from 'react';
import { render } from '@testing-library/react';

const mockOptions: Array<Record<string, any>> = [];

jest.mock('react-markdown', () => ({
    __esModule: true,
    default: (options: Record<string, unknown>) => {
        mockOptions.push(options);
        return null;
    },
}));
jest.mock('remark-gfm', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('rehype-sanitize', () => ({ __esModule: true, default: jest.fn() }));

import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import { EditorMarkdown } from '../EditorMarkdown';

type Renderer = (props: Record<string, any>) => ReactElement;

function mapping(): Record<string, Renderer> {
    render(<EditorMarkdown>{'**hi**'}</EditorMarkdown>);
    return mockOptions.at(-1)!.components;
}

describe('EditorMarkdown', () => {
    it('drops raw HTML, sanitizes the rest and hands over the untouched source', () => {
        mapping();

        expect(mockOptions.at(-1)).toMatchObject({
            skipHtml: true,
            disallowedElements: ['img'],
            children: '**hi**',
        });
        expect(mockOptions.at(-1)!.remarkPlugins).toEqual([remarkGfm]);
        expect(mockOptions.at(-1)!.rehypePlugins).toEqual([rehypeSanitize]);
    });

    it('styles headings, lists and tables explicitly (no typography plugin)', () => {
        const elements = mapping();
        const { getByRole, getAllByRole } = render(
            <elements.h2>
                <elements.ul>
                    <elements.li>first</elements.li>
                    <elements.li>second</elements.li>
                </elements.ul>
            </elements.h2>,
        );

        expect(getByRole('heading', { level: 2 })).toHaveClass('font-semibold', 'text-foreground');
        expect(getByRole('list')).toHaveClass('list-disc');
        expect(getAllByRole('listitem').map(item => item.textContent)).toEqual(['first', 'second']);

        const table = render(
            <elements.table>
                <tbody>
                    <tr>
                        <elements.td>Mon</elements.td>
                    </tr>
                </tbody>
            </elements.table>,
        );
        expect(table.getByRole('table')).toBeInTheDocument();
        expect(table.getByRole('cell')).toHaveClass('border', 'border-line');
    });

    it('opens links in a new tab with a safe rel', () => {
        const elements = mapping();

        const { getByRole } = render(<elements.a href="/plan-advanced/goal-1">Open editor</elements.a>);

        const link = getByRole('link', { name: 'Open editor' });
        expect(link).toHaveAttribute('href', '/plan-advanced/goal-1');
        expect(link).toHaveAttribute('target', '_blank');
        expect(link).toHaveAttribute('rel', 'noopener noreferrer');
        expect(link).toHaveClass('text-accent-blue');
    });

    it('tells fenced code from inline code', () => {
        const elements = mapping();
        const source = '{"action": "add"}';

        const { container, rerender } = render(<elements.pre><elements.code>{source}</elements.code></elements.pre>);
        expect(container.querySelector('pre code')).not.toHaveClass('rounded');

        rerender(<elements.pre><elements.code className="language-json">{source}</elements.code></elements.pre>);
        expect(container.querySelector('pre code')).toHaveClass('language-json');
        expect(container.querySelector('pre code')).not.toHaveClass('rounded');

        rerender(<elements.code>inline</elements.code>);
        expect(container.querySelector('code')).toHaveClass('rounded', 'font-mono');
    });
});
