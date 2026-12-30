// @file: inbox-context command help output
// @consumers: help command
import { style } from '../../../shared/common/style.ts';

/**
 * @purpose Print CLI help for the inbox-context command.
 */
export function printHelp(): void {
  console.info(style.bold('gennady inbox-context — атомарный сбор контекста MR'));
  console.info('');
  console.info('  gennady inbox-context --ref <group/project!iid> [флаги]');
  console.info('');
  console.info(style.bold('Флаги:'));
  console.info('  --ref <ref>              MR ref (обязателен)');
  console.info('  --url <webUrl>           MR web URL (альтернатива --ref)');
  console.info('  --vcs-host=<host>      GitLab host (автодетект из origin)');
  console.info('  --force-review           Свежий полный проход (игнорирует delta-снимок)');
  console.info('  --skip-worktree          Без клона — changeset и worktree пусты');
  console.info('  --skip-threads           Без обсуждений — threads/stage пусты');
  console.info('  --repos-base=<dir>       База поиска клонов (default ~/Developer)');
  console.info('  --state-dir=<dir>        Директория состояния (default ~/.gennady)');
  console.info('  --json                   Вывод в JSON (по умолчанию)');
  console.info('');
  console.info(style.bold('Вывод (JSON):'));
  console.info('  ref, title, webUrl — идентификация MR');
  console.info('  myRole — reviewer (default) | author (мой/назначенный MR)');
  console.info('  reviewPlanRequired — true при наличии worktree (явный URL всегда ведёт в ревью)');
  console.info(
    '  route — intent (review_full|update_review_delta|author_self_review|author_delta_self_review), reviewBaseSha, directives, nextCommands'
  );
  console.info('  worktree — path, base, diffRefs, repoLayout');
  console.info('  changeset — files [{path, status, plus, minus}], totals, byCategory');
  console.info(
    '  stage — review_needed | reply_needed | awaiting_reply | idle (информативно; бот/сервис-заметки игнорируются)'
  );
  console.info('  openQuestions, lastAuthor — из обсуждений (без сервисных/бот аккаунтов)');
  console.info('  threads — { all, drafts } — полные треды и черновики');
  console.info('  package — role, author, reviewers, description, approvedBy');
}
