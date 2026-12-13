'use client';

import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Book, X, ChevronRight, MessageSquare } from 'lucide-react';
import { PROMPT_LIBRARY } from '@/lib/data/prompts';

interface PromptLibraryProps {
    isOpen: boolean;
    onClose: () => void;
    onSelectPrompt: (_text: string) => void;
}

export default function PromptLibrary({ isOpen, onClose, onSelectPrompt }: PromptLibraryProps) {
    const [selectedCategory, setSelectedCategory] = useState<string>(PROMPT_LIBRARY[0].category);

    useEffect(() => {
        if (!isOpen) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isOpen, onClose]);

    if (!isOpen) return null;

    const activeCategory = PROMPT_LIBRARY.find((c) => c.category === selectedCategory);

    const modalContent = (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-black/[var(--modal-backdrop-opacity)]"
            role="dialog"
            aria-modal="true"
            aria-label="Prompt Library"
            onClick={(e) => {
                if (e.target === e.currentTarget) onClose();
            }}
        >
            <div className="bg-background-secondary border border-line rounded-md w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden animate-fade-in">
                {/* Header */}
                <div className="px-4 sm:px-6 py-4 border-b border-line flex items-center justify-between bg-background-secondary shrink-0">
                    <div className="flex items-center gap-3">
                        <div className="bg-background-tertiary p-2 rounded-md">
                            <Book className="w-5 h-5 text-foreground-muted" />
                        </div>
                        <div>
                            <h2 className="text-lg font-semibold text-foreground">Prompt Library</h2>
                            <p className="text-xs text-foreground-muted">Curated questions for your AI Coach</p>
                        </div>
                    </div>
                    <button
                        type="button"
                        aria-label="Close prompt library"
                        onClick={onClose}
                        className="text-foreground-muted hover:text-foreground transition-colors p-2 hover:bg-foreground/5 rounded-full"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* Content */}
                <div className="flex-1 flex flex-col sm:flex-row overflow-hidden">
                    {/* Sidebar / Categories */}
                    <div className="w-full sm:w-1/3 border-b sm:border-b-0 sm:border-r border-line overflow-x-auto sm:overflow-y-auto bg-background-tertiary shrink-0">
                        <div className="p-2 sm:p-3 flex sm:flex-col gap-1 sm:space-y-1">
                            {PROMPT_LIBRARY.map((category) => (
                                <button
                                    key={category.category}
                                    type="button"
                                    onClick={() => setSelectedCategory(category.category)}
                                    className={`shrink-0 sm:w-full text-left px-3 sm:px-4 py-2 sm:py-3 rounded-md text-sm transition-colors flex items-center justify-between gap-2 group whitespace-nowrap sm:whitespace-normal ${selectedCategory === category.category
                                            ? 'bg-accent-orange text-white'
                                            : 'text-foreground-muted hover:bg-surface-hover hover:text-foreground'
                                        }`}
                                >
                                    <span>{category.category}</span>
                                    {selectedCategory === category.category && (
                                        <ChevronRight className="w-4 h-4 opacity-50 hidden sm:block" />
                                    )}
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* Prompts List */}
                    <div className="flex-1 overflow-y-auto bg-background-secondary p-3 sm:p-6">
                        <div className="space-y-4">
                            {activeCategory?.prompts.map((prompt, index) => (
                                <button
                                    key={index}
                                    onClick={() => {
                                        onSelectPrompt(prompt.text);
                                        onClose();
                                    }}
                                    className="w-full text-left bg-background-secondary hover:bg-surface-hover border border-line hover:border-line-strong rounded-md p-4 transition-colors group"
                                >
                                    <div className="flex items-start gap-3">
                                        <div className="mt-1 bg-background-tertiary group-hover:bg-accent-orange/10 p-1.5 rounded-sm transition-colors">
                                            <MessageSquare className="w-4 h-4 text-foreground-muted group-hover:text-accent-orange" />
                                        </div>
                                        <div>
                                            <h3 className="font-medium text-foreground mb-1 group-hover:text-foreground transition-colors">
                                                {prompt.title}
                                            </h3>
                                            <p className="text-sm text-foreground-muted line-clamp-2 leading-relaxed">
                                                {prompt.text}
                                            </p>
                                        </div>
                                    </div>
                                </button>
                            ))}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );

    if (typeof document !== 'undefined') {
        return createPortal(modalContent, document.body);
    }

    return modalContent;
}
