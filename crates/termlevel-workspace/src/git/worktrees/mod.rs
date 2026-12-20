//! Worktree enumeration, lightweight cross-worktree status overview, and
//! `.git/worktrees` watching.

mod compare;
mod list;
mod overview;
pub mod watch;

#[cfg(test)]
mod tests;

pub(super) use compare::worktree_compare_sync;
#[cfg(test)]
pub(crate) use list::list_worktrees;
pub(crate) use list::list_worktrees_in;
#[cfg(test)]
pub(super) use list::parse_worktrees;
pub(super) use list::worktrees_sync;
pub(super) use overview::worktree_overview_sync;
