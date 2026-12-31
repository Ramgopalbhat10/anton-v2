import { PrChecks, PrMetadata, PrStatus, prNumber } from '@/components/marks/pr-status';
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Blocks,
  Check,
  ExternalLink,
  GitPullRequest,
  MessageCircleQuestion,
} from "@/lib/icons";
import { createContext, memo, useContext, useState } from "react";
import { Badge, Icon, IconBtn } from "@/components/kit/signal";
import { InlineMerge, MergeBox, type MergeMethod } from '@/components/workspace/pr-merge';
import { field } from "@/components/thread/tool-describe";
import { api } from "@/lib/api";
import type { TaskSkillUsage } from "@/lib/api/plugins";
import { taskQueries } from "@/lib/task-queries";
import { cn } from "@/lib/utils";

export type ReplyActions = { send: (text: string) => void; busy: boolean };
export const ReplyActions = createContext<ReplyActions>({
  send: () => undefined,
  busy: true,
});

/** What a card in one reply knows of the conversation after it. */
export type ReplyPlace = { latest: boolean; answer: string | null };

const same = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

type AskOption = { label: string; detail?: string };

export function askOf(input: unknown): {
  question: string;
  options: AskOption[];
  recommended: number | null;
} {
  const record =
    input && typeof input === "object"
      ? (input as Record<string, unknown>)
      : {};
  const options = Array.isArray(record.options)
    ? record.options.flatMap((option) =>
        option &&
        typeof option === "object" &&
        typeof (option as AskOption).label === "string"
          ? [option as AskOption]
          : [],
      )
    : [];
  const recommended =
    typeof record.recommended === "number" && options[record.recommended]
      ? record.recommended
      : null;
  return { question: field(input, "question"), options, recommended };
}

export const AskCard = memo(function AskCard({
  input,
  place,
}: {
  input: unknown;
  place: ReplyPlace;
}) {
  const { send, busy } = useContext(ReplyActions);
  const { question, options, recommended } = askOf(input);
  const picked =
    place.answer === null
      ? -1
      : options.findIndex((option) => same(option.label, place.answer ?? ""));
  const open = place.latest && place.answer === null;
  if (place.answer !== null)
    return (
      <AnsweredCard
        question={question}
        answer={picked === -1 ? place.answer : options[picked].label}
        index={picked}
      />
    );
  return (
    <section className={cn("in-callout overflow-hidden", open && "in-callout--warn")} aria-label="Question">
      <header className="flex items-start gap-2.5 px-3 pt-3 pb-2.5">
        <span className={cn("mt-0.5 inline-flex shrink-0 items-center justify-center", open ? "text-(--warn)" : "text-(--text-3)")}>
          <Icon icon={MessageCircleQuestion} size={16} />
        </span>
        <h3 className="m-0 min-w-0 flex-1 text-body-lg leading-[20px] font-medium text-(--text)">
          {question}
        </h3>
      </header>
      <div
        className="flex flex-col gap-1 px-2 pb-2"
        role="group"
        aria-label={question}
      >
        {options.map((option, index) => {
          const chosen = index === picked;
          return (
            <button
              key={option.label}
              type="button"
              disabled={!open || busy}
              aria-pressed={chosen}
              onClick={() => send(option.label)}
              className={cn(
                "group/option flex min-h-9 items-center gap-2.5 rounded-control border px-2.5 py-1.5 text-left outline-none focus-visible:shadow-(--focus)",
                chosen
                  ? "border-(--accent-line) bg-(--accent-soft)"
                  : "border-(--line-strong) bg-(--bg-panel)",
                open && !busy
                  ? "hover:border-(--line-strong) hover:bg-(--bg-hover)"
                  : "cursor-default",
                !open && !chosen && "opacity-55",
              )}
            >
              <span
                className={cn(
                  "in-num inline-flex size-5 shrink-0 items-center justify-center rounded-control border text-micro",
                  chosen
                    ? "border-(--accent-line) text-(--accent-text)"
                    : "border-(--line-strong) text-(--text-3)",
                )}
              >
                {chosen ? <Icon icon={Check} size={11} /> : index + 1}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-body leading-[18px] text-(--text)">
                  {option.label}
                </span>
                {option.detail ? (
                  <span className="text-small leading-[16px] text-(--text-3)">
                    {option.detail}
                  </span>
                ) : null}
              </span>
              {index === recommended ? (
                <Badge tone="accent">Recommended</Badge>
              ) : null}
            </button>
          );
        })}
      </div>
      {open ? (
        <div className="border-t border-(--line) px-3.5 py-2 text-small text-(--text-3)">
          Pick one, or type your own answer below.
        </div>
      ) : null}
    </section>
  );
});

function AnsweredCard({
  question,
  answer,
  index,
}: {
  question: string;
  answer: string;
  index: number;
}) {
  return (
    <section
      className="in-card flex flex-col gap-1.5 px-3.5 py-2.5"
      aria-label="Answered question"
    >
      <span className="text-small leading-[16px] text-(--text-3)">
        Question
      </span>
      <h3 className="m-0 text-body leading-[19px] font-normal text-(--text)">
        {question}
      </h3>
      <p className="m-0 flex min-w-0 items-center gap-2 text-body leading-[18px]">
        <span className="inline-flex shrink-0 items-center gap-1 text-(--ok)">
          <Icon icon={Check} size={12} />
          {index >= 0 ? (
            <span className="in-num text-small">
              {String.fromCharCode(65 + index)}
            </span>
          ) : null}
        </span>
        <span className="min-w-0 truncate font-medium text-(--text)">
          {answer}
        </span>
        <span className="shrink-0 text-small text-(--text-3)">
          {index >= 0 ? "You chose" : "You answered"}
        </span>
      </p>
    </section>
  );
}

/** Only fetch the full PR when the user asks to merge, not on every reply or agent step. */
function ChatMerge({ sessionId, url, conflictBase }: { sessionId: string; url: string; conflictBase?: string }) {
  const queryClient = useQueryClient();
  const [detail, setDetail] = useState<Awaited<ReturnType<typeof api.pull>> | null>(null);
  const [method, setMethod] = useState<MergeMethod>('squash');
  const load = useMutation({
    mutationFn: async (_intent: 'merge' | 'refresh') => {
      const number = Number(prNumber(url));
      if (!number) throw new Error('This pull request cannot be merged here.');
      const list = await queryClient.fetchQuery({ queryKey: ['pulls', sessionId], queryFn: () => api.pulls(sessionId), staleTime: 0 });
      if (!list.pulls.some((item) => item.number === number && item.url === url)) throw new Error('This pull request is not recorded for this task. Open it on GitHub to merge.');
      const pull = await queryClient.fetchQuery({ queryKey: ['pull', sessionId, number], queryFn: () => api.pull(sessionId, number), staleTime: 0 });
      if (pull.url !== url) throw new Error('This pull request could not be verified.');
      return pull;
    },
    onSuccess: setDetail,
  });
  const refresh = (selected: MergeMethod) => {
    setMethod(selected);
    setDetail(null);
    load.mutate('refresh');
  };
  if (detail) return (
    <MergeBox sessionId={sessionId} pull={detail} ownWork compact initialConfirming={load.variables === 'merge'}
      initialMethod={method} onMerged={setDetail} onRefresh={refresh} />
  );
  const conflict = conflictBase && load.isIdle ? `Conflicts with ${conflictBase}. Ask Anton to fix them.` : null;
  return <InlineMerge method={method} onChange={setMethod} onClick={() => load.mutate('merge')} onRefresh={() => refresh(method)}
    pending={load.isPending ? 'Checking pull request…' : undefined} problem={load.error?.message ?? conflict} conflict={Boolean(conflict)} />;
}

/** What a skill did in this task, in a tooltip's words. */
export function skillUsageTitle(item: TaskSkillUsage): string {
  const how = !item.activated ? 'You asked for it, but it never loaded' : item.trigger === 'user_named' ? 'You asked for it with /' + item.skill : item.trigger === 'subagent' ? 'A subagent loaded it' : 'The agent chose it';
  const parts = [how];
  if (item.linesAdded) parts.push(`${item.linesAdded} line${item.linesAdded === 1 ? '' : 's'} written in ${item.files} file${item.files === 1 ? '' : 's'} while it was loaded`);
  if (item.resourceReads) parts.push(`read ${item.resourceReads} of its file${item.resourceReads === 1 ? '' : 's'}`);
  if (item.scriptRuns) parts.push(`ran its scripts ${item.scriptRuns} time${item.scriptRuns === 1 ? '' : 's'}${item.failedScripts ? `, ${item.failedScripts} failed` : ''}`);
  if (item.problems) parts.push(`${item.problems} problem${item.problems === 1 ? '' : 's'} reported`);
  return parts.join(' · ');
}

/** The skills this task asked for or activated, the ones that wrote the most first. */
function PrSkills({ sessionId }: { sessionId: string }) {
  const usage = useQuery({ queryKey: ['skill-usage', sessionId], queryFn: () => api.skillUsage(sessionId), staleTime: 60_000 });
  const skills = usage.data?.skills ?? [];
  if (!skills.length) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-t border-(--line) px-3.5 py-2 text-small text-(--text-3)">
      <span className="flex items-center gap-1"><Icon icon={Blocks} size={12} />Skills</span>
      {skills.map((item) => (
        <span key={item.skill} title={skillUsageTitle(item)} aria-label={`${item.skill}: ${skillUsageTitle(item)}`}>
          <Badge tone={item.activated ? 'neutral' : 'warning'}>
            {item.skill}
            {item.trigger === 'user_named' ? <span className="text-(--text-3)">· asked</span> : null}
            {!item.activated ? <span>· not used</span> : null}
          </Badge>
        </span>
      ))}
    </div>
  );
}

/** Anton left this head out of its automatic review; one tap asks for it anyway. */
function ReviewSkipped({ sessionId, reason }: { sessionId: string; reason: string }) {
  const queryClient = useQueryClient();
  const review = useMutation({
    mutationFn: () => api.reviewPullRequest(sessionId),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: taskQueries.session(sessionId).queryKey }),
  });
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-(--line) px-3.5 py-2 text-small text-(--text-3)">
      <span className="min-w-0 flex-1">Review skipped: {reason}</span>
      {review.isError ? <span role="alert" className="text-(--bad)">{review.error.message}</span> : null}
      <IconBtn size="sm" icon={review.isSuccess ? Check : GitPullRequest}
        label={review.isSuccess ? 'Review started' : review.isPending ? 'Starting…' : 'Review now'}
        disabled={review.isPending || review.isSuccess} onClick={() => review.mutate()} />
    </div>
  );
}

export const PullRequestCard = memo(function PullRequestCard({
  sessionId,
  url,
  title,
}: {
  sessionId: string;
  url: string;
  title: string;
}) {
  const session = useQuery(taskQueries.session(sessionId));
  const pull = session.data?.prUrl === url ? session.data.pullRequest : null;
  const canMerge = session.data && !session.data.review && pull?.state === 'open';
  // .in-card lays itself out as a column, so the row is a link inside it.
  return (
    <div className="in-card @container/pr overflow-hidden">
      <div className="relative flex min-w-0 flex-col px-3.5 py-2.5 text-small leading-[16px] text-(--text-3)">
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="group/pr flex min-w-0 flex-col gap-1.5 rounded-inner no-underline outline-none focus-visible:shadow-(--focus)"
        >
          <span className={cn('flex items-center gap-2 text-body leading-[18px] text-(--text)', canMerge && 'min-h-6 pr-15')}>
            <span className="wrap-anywhere group-hover/pr:underline">{title || "Pull request"}</span>
            <Icon icon={ExternalLink} size={12} className="text-(--text-3)" />
          </span>
          <span className="flex min-w-0 items-center gap-2">
            <PrStatus thread={{ prUrl: url, pullRequest: pull }} showFailing={false} showConflicts={!canMerge} />
            <PrMetadata sessionId={sessionId} url={url} />
          </span>
        </a>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 has-[>span]:mt-1.5 @min-[540px]/pr:flex-nowrap @min-[540px]/pr:[&>span~span]:border-l @min-[540px]/pr:[&>span~span]:border-(--line-strong) @min-[540px]/pr:[&>span~span]:pl-3">
          <PrChecks pull={pull ?? null} />
          {canMerge ? <ChatMerge key={url} sessionId={sessionId} url={url} conflictBase={pull.conflicts ? session.data.baseBranch || 'the base branch' : undefined} /> : null}
        </div>
      </div>
      {session.data?.reviewSkip && pull?.state === 'open' ? <ReviewSkipped sessionId={sessionId} reason={session.data.reviewSkip.reason} /> : null}
      <PrSkills sessionId={sessionId} />
    </div>
  );
});
