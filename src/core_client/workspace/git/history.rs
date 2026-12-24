//! History, commit detail, blame, and patch-export `GitService` RPC wrappers.

use super::{
    convert::{
        from_pb_blame, from_pb_commit_detail, from_pb_log, from_pb_revision_compare,
        from_pb_stashes,
    },
    run_git_read,
};
use crate::{
    core_client::transport::git_client,
    git::{
        RepoBlame, RepoCommitDetail, RepoDiffContent, RepoLog, RepoLogFilter, RepoRevisionCompare,
        RepoStashes,
    },
};
use termlevel_protocol::pb::{
    GitBlameRequest, GitCommitFileDiffRequest, GitCommitRequest, GitCompareFileRequest,
    GitCompareRevisionsRequest, GitFormatPatchRequest, GitLogFilter, GitLogRequest,
    GitMatchRefsRequest, GitResumeHistoryRequest, GitRevisionFileRequest, GitRootOwnerRequest,
};

fn to_pb_log_filter(filter: Option<RepoLogFilter>) -> Option<GitLogFilter> {
    let f = filter?;
    let pb = GitLogFilter {
        path: f.path.unwrap_or_default(),
        line_start: f.line_start.unwrap_or(0),
        line_end: f.line_end.unwrap_or(0),
        grep: f.grep.unwrap_or_default(),
        pickaxe: f.pickaxe.unwrap_or_default(),
        author: f.author.unwrap_or_default(),
        since: f.since.unwrap_or(0),
        no_merges: f.no_merges.unwrap_or(false),
    };
    if pb.path.is_empty()
        && pb.line_start == 0
        && pb.grep.is_empty()
        && pb.pickaxe.is_empty()
        && pb.author.is_empty()
        && pb.since <= 0
        && !pb.no_merges
    {
        None
    } else {
        Some(pb)
    }
}

pub(crate) async fn log(
    root: String,
    scope: String,
    limit: u32,
    skip: u32,
    filter: Option<RepoLogFilter>,
    owner: u32,
) -> RepoLog {
    let pb_filter = to_pb_log_filter(filter);
    run_git_read(owner, "log", move |ch, remote_owner| async move {
        git_client(ch)
            .log(GitLogRequest {
                root,
                scope,
                limit,
                skip,
                owner: remote_owner,
                filter: pb_filter,
            })
            .await
            .map(|r| from_pb_log(r.into_inner()))
            .map_err(|e| e.message().to_owned())
    })
    .await
    .unwrap_or_else(RepoLog::failed)
}

pub(crate) async fn resume_history(
    root: String,
    scope: String,
    count: u32,
    filter: Option<RepoLogFilter>,
    owner: u32,
) -> bool {
    let pb_filter = to_pb_log_filter(filter);
    run_git_read(owner, "resume", move |ch, remote_owner| async move {
        git_client(ch)
            .resume_history(GitResumeHistoryRequest {
                root,
                scope,
                count,
                owner: remote_owner,
                filter: pb_filter,
            })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
    .unwrap_or(false)
}

pub(crate) async fn match_refs(query: String, owner: u32) -> Result<Vec<String>, String> {
    run_git_read(owner, "search", move |ch, remote_owner| async move {
        git_client(ch)
            .match_refs(GitMatchRefsRequest {
                query,
                owner: remote_owner,
            })
            .await
            .map(|r| r.into_inner().values)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn commit(
    root: String,
    oid: String,
    parent_index: u32,
    owner: u32,
) -> RepoCommitDetail {
    let fallback = oid.clone();
    let fallback_inner = oid.clone();
    run_git_read(owner, "commit", move |ch, remote_owner| async move {
        git_client(ch)
            .commit(GitCommitRequest {
                root,
                oid,
                owner: remote_owner,
                parent_index,
            })
            .await
            .map(|r| from_pb_commit_detail(r.into_inner(), fallback_inner))
            .map_err(|e| e.message().to_owned())
    })
    .await
    .unwrap_or_else(|error| RepoCommitDetail::failed(fallback, error))
}

pub(crate) async fn commit_file_diff(
    root: String,
    oid: String,
    path: String,
    parent_index: u32,
    owner: u32,
) -> Result<String, String> {
    run_git_read(owner, "commit-diff", move |ch, remote_owner| async move {
        git_client(ch)
            .commit_file_diff(GitCommitFileDiffRequest {
                root,
                oid,
                path,
                owner: remote_owner,
                parent_index,
            })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn commit_file_content(
    root: String,
    oid: String,
    path: String,
    parent_index: u32,
    owner: u32,
) -> Result<RepoDiffContent, String> {
    run_git_read(owner, "commit-diff", move |ch, remote_owner| async move {
        let req = GitCommitFileDiffRequest {
            root,
            oid,
            path,
            owner: remote_owner,
            parent_index,
        };
        match git_client(ch.clone())
            .commit_file_content(req.clone())
            .await
        {
            Ok(resp) => {
                let inner = resp.into_inner();
                Ok(RepoDiffContent {
                    patch: inner.patch,
                    old_text: inner.old_text,
                    new_text: inner.new_text,
                })
            }
            Err(e) if e.code() == tonic::Code::Unimplemented => {
                let patch = git_client(ch)
                    .commit_file_diff(req)
                    .await
                    .map(|r| r.into_inner().value)
                    .map_err(|err| err.message().to_owned())?;
                Ok(RepoDiffContent {
                    patch,
                    old_text: None,
                    new_text: None,
                })
            }
            Err(e) => Err(e.message().to_owned()),
        }
    })
    .await
}

pub(crate) async fn format_patch(
    root: String,
    oids: Vec<String>,
    owner: u32,
) -> Result<String, String> {
    run_git_read(owner, "format-patch", move |ch, remote_owner| async move {
        git_client(ch)
            .format_patch(GitFormatPatchRequest {
                root,
                oids,
                owner: remote_owner,
            })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn blame(
    root: String,
    path: String,
    ignore_whitespace: bool,
    revision: Option<String>,
    owner: u32,
) -> RepoBlame {
    let revision = revision.and_then(|r| {
        let trimmed = r.trim().to_owned();
        (!trimmed.is_empty()).then_some(trimmed)
    });
    run_git_read(owner, "blame", move |ch, remote_owner| async move {
        match git_client(ch)
            .blame(GitBlameRequest {
                root,
                path,
                owner: remote_owner,
                ignore_whitespace,
                revision,
            })
            .await
        {
            Ok(resp) => Ok(from_pb_blame(resp.into_inner())),
            Err(e) if e.code() == tonic::Code::Unimplemented => Ok(RepoBlame::default()),
            Err(e) => Err(e.message().to_owned()),
        }
    })
    .await
    .unwrap_or_else(RepoBlame::failed)
}

pub(crate) async fn compare_revisions(
    root: String,
    base_ref: String,
    head_ref: String,
    owner: u32,
) -> RepoRevisionCompare {
    run_git_read(
        owner,
        "compare-revisions",
        move |ch, remote_owner| async move {
            git_client(ch)
                .compare_revisions(GitCompareRevisionsRequest {
                    root,
                    base_ref,
                    head_ref,
                    owner: remote_owner,
                })
                .await
                .map(|r| from_pb_revision_compare(r.into_inner()))
                .map_err(|e| e.message().to_owned())
        },
    )
    .await
    .unwrap_or_else(RepoRevisionCompare::failed)
}

pub(crate) async fn compare_file_content(
    root: String,
    base_ref: String,
    head_ref: String,
    path: String,
    owner: u32,
) -> Result<RepoDiffContent, String> {
    run_git_read(owner, "compare-diff", move |ch, remote_owner| async move {
        let inner = git_client(ch)
            .compare_file_content(GitCompareFileRequest {
                root,
                base_ref,
                head_ref,
                path,
                owner: remote_owner,
            })
            .await
            .map_err(|e| e.message().to_owned())?
            .into_inner();
        Ok(RepoDiffContent {
            patch: inner.patch,
            old_text: inner.old_text,
            new_text: inner.new_text,
        })
    })
    .await
}

pub(crate) async fn read_revision_text(
    root: String,
    revision: String,
    path: String,
    owner: u32,
) -> Result<String, String> {
    run_git_read(owner, "revision-file", move |ch, remote_owner| async move {
        git_client(ch)
            .read_revision_text(GitRevisionFileRequest {
                root,
                revision,
                path,
                owner: remote_owner,
            })
            .await
            .map(|r| r.into_inner().value)
            .map_err(|e| e.message().to_owned())
    })
    .await
}

pub(crate) async fn stashes(root: String, owner: u32) -> RepoStashes {
    run_git_read(owner, "stashes", move |ch, remote_owner| async move {
        match git_client(ch)
            .stashes(GitRootOwnerRequest {
                root,
                owner: remote_owner,
            })
            .await
        {
            Ok(resp) => Ok(from_pb_stashes(resp.into_inner())),
            Err(e) if e.code() == tonic::Code::Unimplemented => Ok(RepoStashes::default()),
            Err(e) => Err(e.message().to_owned()),
        }
    })
    .await
    .unwrap_or_else(RepoStashes::failed)
}
