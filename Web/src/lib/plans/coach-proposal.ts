export function coachProposalKey(proposalHash: string) {
    return 'chat-' + proposalHash.slice(0, 48);
}
