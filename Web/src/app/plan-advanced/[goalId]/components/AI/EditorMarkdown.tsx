'use client';

import { createContext, useContext, type ComponentProps } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import { cn } from '@/lib/utils';

type ElementProps<Tag extends keyof Components> = ComponentProps<Tag> & { node?: unknown };

/** True while rendering the `<code>` inside a `<pre>`, i.e. a fenced block. */
const InCodeBlock = createContext(false);

/** A fenced block inherits the `pre` styling; inline code gets its own. */
function MarkdownCode({ node: _node, className, ...props }: ElementProps<'code'>) {
    const inBlock = useContext(InCodeBlock);
    return (
        <code
            className={inBlock ? className : 'rounded bg-background-tertiary px-1 font-mono text-[11px] text-foreground'}
            {...props}
        />
    );
}

const heading = 'font-semibold text-foreground';

// The Tailwind typography plugin is not installed, so every element is styled
// explicitly. HTML in the source is dropped outright (never interpreted), and
// rehype-sanitize runs as a second layer on everything that remains.
const COMPONENTS: Components = {
    h1: ({ node: _node, ...props }: ElementProps<'h1'>) => <h1 className={cn(heading, 'my-2 text-sm')} {...props} />,
    h2: ({ node: _node, ...props }: ElementProps<'h2'>) => <h2 className={cn(heading, 'my-2 text-sm')} {...props} />,
    h3: ({ node: _node, ...props }: ElementProps<'h3'>) => <h3 className={cn(heading, 'my-2 text-sm')} {...props} />,
    h4: ({ node: _node, ...props }: ElementProps<'h4'>) => <h4 className={cn(heading, 'my-1.5')} {...props} />,
    h5: ({ node: _node, ...props }: ElementProps<'h5'>) => <h5 className={cn(heading, 'my-1.5')} {...props} />,
    h6: ({ node: _node, ...props }: ElementProps<'h6'>) => <h6 className={cn(heading, 'my-1.5')} {...props} />,
    p: ({ node: _node, ...props }: ElementProps<'p'>) => <p className="my-1.5" {...props} />,
    ul: ({ node: _node, ...props }: ElementProps<'ul'>) => <ul className="my-1.5 list-disc space-y-0.5 pl-5" {...props} />,
    ol: ({ node: _node, ...props }: ElementProps<'ol'>) => <ol className="my-1.5 list-decimal space-y-0.5 pl-5" {...props} />,
    li: ({ node: _node, ...props }: ElementProps<'li'>) => <li className="pl-0.5" {...props} />,
    strong: ({ node: _node, ...props }: ElementProps<'strong'>) => <strong className={heading} {...props} />,
    del: ({ node: _node, ...props }: ElementProps<'del'>) => <del className="line-through" {...props} />,
    blockquote: ({ node: _node, ...props }: ElementProps<'blockquote'>) => (
        <blockquote className="my-1.5 border-l-2 border-line-strong pl-2 italic text-foreground-muted" {...props} />
    ),
    a: ({ node: _node, ...props }: ElementProps<'a'>) => (
        <a {...props} className="text-accent-blue underline hover:no-underline" target="_blank" rel="noopener noreferrer" />
    ),
    pre: ({ node: _node, children, ...props }: ElementProps<'pre'>) => (
        <pre
            className="my-1.5 overflow-x-auto rounded-md border border-line bg-background-tertiary p-2 font-mono text-[11px] text-foreground"
            {...props}
        >
            <InCodeBlock.Provider value>{children}</InCodeBlock.Provider>
        </pre>
    ),
    code: MarkdownCode,
    table: ({ node: _node, ...props }: ElementProps<'table'>) => (
        <div className="my-1.5 overflow-x-auto">
            <table className="w-full border-collapse text-[11px]" {...props} />
        </div>
    ),
    th: ({ node: _node, ...props }: ElementProps<'th'>) => (
        <th className="border border-line px-1.5 py-1 text-left font-semibold text-foreground" {...props} />
    ),
    td: ({ node: _node, ...props }: ElementProps<'td'>) => <td className="border border-line px-1.5 py-1 align-top" {...props} />,
    hr: ({ node: _node, ...props }: ElementProps<'hr'>) => <hr className="my-2 border-line" {...props} />,
};

/** Compact Markdown for AI text inside the plan editor. Font size follows the parent. */
export function EditorMarkdown({ children, className }: { children: string; className?: string }) {
    return (
        <div className={cn('min-w-0 break-words leading-relaxed text-foreground-secondary [&>*:first-child]:mt-0 [&>*:last-child]:mb-0', className)}>
            <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                rehypePlugins={[rehypeSanitize]}
                // Models sometimes emit HTML or external images; never show or fetch them.
                skipHtml
                disallowedElements={['img']}
                components={COMPONENTS}
            >
                {children}
            </ReactMarkdown>
        </div>
    );
}
