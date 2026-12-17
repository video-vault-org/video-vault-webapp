import { Session } from '@/domain/Session';
import { User } from '@/domain/User';
import { UserDisplayName } from '@/domain/UserDisplayName';
import { Video } from '@/domain/Video';
import { Comment } from '@/domain/Comment';
import { AttemptsCount } from '@/domain/AttemptsCount';

/**
 * Database operations expose recognized uniqueness and conditional-write conflicts as DatabaseConflictError.
 * Driver-backed conflicts retain the original exception as cause; unrelated errors propagate unchanged.
 */
interface DatabaseAdapter {
  /**
   * Opens the database connection.
   */
  open(): Promise<void>;

  /**
   * Closes the database connection.
   */
  close(): Promise<void>;

  /**
   * Initializes the database.
   * Creates the required tables, indexes, primary keys, etc.
   */
  initialize(): Promise<void>;

  /** Stores a session whose sessionId is an SHA-256 digest, never the browser credential. */
  createSession(session: Session): Promise<void>;

  /** Finds a session by credential digest. Expiry must also be checked by AuthService. */
  findSessionById({ sessionId }: { sessionId: string }): Promise<Session | null>;

  /** Atomically extends an existing unexpired session, never shortens it or recreates missing/expired sessions. Returns the stored expiry or null. */
  renewSessionById({ sessionId, now, expiresAt }: { sessionId: string; now: number; expiresAt: number }): Promise<number | null>;

  /** Revokes one session immediately. Missing sessions are ignored. */
  deleteSessionById({ sessionId }: { sessionId: string }): Promise<void>;

  /** Strongly reads the user's revocation version; an absent record has version ''. */
  findSessionVersionByUserId({ userId }: { userId: string }): Promise<string>;

  /** Atomically replaces the revocation version, invalidating all previously issued sessions. */
  changeSessionVersionByUserId({ userId, version }: { userId: string; version: string }): Promise<void>;

  /**
   * Creates a new user
   * @param user The user to be created, with loginHash already encoded as a salted scrypt string.
   * @throws DatabaseConflictError if the username is already in use or another uniqueness constraint is violated.
   */
  createUser(user: User): Promise<void>;

  /**
   * Changes the users displayName, matched by its userId
   * @param userId The id of the user to be changed
   * @param displayName The desired new username
   */
  changeUsersDisplayNameByUserId({ userId, displayName }: { userId: string; displayName: string }): Promise<void>;

  /**
   * Atomically changes the user's username and loginHash, matched by userId.
   * The client must derive a new loginHash because the username is part of its Argon2id salt.
   * @param userId The id of the user to be changed
   * @param username The desired new username
   * @param loginHash The new salted scrypt string, hashed by UserService from the client's new loginHash.
   * @throws DatabaseConflictError if another user already has the username or a conditional write conflicts.
   */
  changeUsersUsernameByUserId({ userId, username, loginHash }: { userId: string; username: string; loginHash: string }): Promise<void>;

  /**
   * Changes the users password attributes, matched by its userId
   * @param userId The id of the user to be changed
   * @param loginHash The new salted scrypt string; hashing is performed by UserService before calling the adapter.
   * @param passwordKeySalt The new passwordKeySalt
   * @param userKey The new userKey
   */
  changeUsersPasswordByUserId({ userId, loginHash, passwordKeySalt, userKey }: { userId: string; loginHash: string; passwordKeySalt: string; userKey: string }): Promise<void>;

  /**
   * Atomically stores the first wrapped archive keys and their password-key salt for an admin with an empty userKey.
   * Returns false if the user is missing, is not an admin or already has keys. Never changes loginHash.
   */
  initializeUsersKeysByUserId({ userId, passwordKeySalt, userKey }: { userId: string; passwordKeySalt: string; userKey: string }): Promise<boolean>;

  /**
   * Changes the users admin role flag, matched by its userId
   * @param userId The id of the user to be changed
   * @param admin The new admin role state (boolean)
   */
  changeUsersAdminRoleByUserId({ userId, admin }: { userId: string; admin: boolean }): Promise<void>;

  /**
   * Changes the users editor role flag, matched by its userId
   * @param userId The id of the user to be changed
   * @param editor The new editor role state (boolean)
   */
  changeUsersEditorRoleByUserId({ userId, editor }: { userId: string; editor: boolean }): Promise<void>;

  /**
   * Changes the users moderator role flag, matched by its userId
   * @param userId The id of the user to be changed
   * @param moderator The new moderator role state (boolean)
   */
  changeUsersModeratorRoleByUserId({ userId, moderator }: { userId: string; moderator: boolean }): Promise<void>;

  /**
   * Finds one user, matched by its userId
   * @param userId The id of the user to be found
   */
  findOneUserByUserId({ userId }: { userId: string }): Promise<User | null>;

  /**
   * Finds one user, matched by its username
   * @param username The username of the user to be found
   */
  findOneUserByUsername({ username }: { username: string }): Promise<User | null>;

  /**
   * Loads only userId and displayName for the distinct requested IDs; missing users are omitted.
   * Empty input returns an empty array. Result order is unspecified; no names are cached.
   * @throws If a database query fails, including an incomplete batch that cannot be retried successfully.
   */
  findDisplayNamesByUserIds({ userIds }: { userIds: string[] }): Promise<UserDisplayName[]>;

  /**
   * Finds all users
   */
  findAllUsers(): Promise<User[]>;

  /**
   * Deletes a user, matched by its userId
   * @param userId The id of the user to be deleted
   */
  deleteUserByUserId({ userId }: { userId: string }): Promise<void>;

  /**
   * Posts a new video. Its videoId must be unique, including permanently retained tombstones.
   * @param video The video to be posted
   * @throws DatabaseConflictError if an adapter's uniqueness constraint is violated.
   */
  postVideo(video: Video): Promise<void>;

  /**
   * Changes a videos title, matched by its videoId
   * @param videoId The id of the video to be changed
   * @param title The new title
   * @param lastModified The new lastModified date
   * @param hmac The new hmac
   */
  changeVideosTitleByVideoId({ videoId, title, lastModified, hmac }: { videoId: string; title: string; lastModified: Date; hmac: string }): Promise<void>;

  /**
   * Atomically changes a video's description, lastModified and hmac, matched by videoId.
   * Missing videos are left unchanged; other attributes are preserved.
   * @param videoId The ID of the video to update.
   * @param description The new client-encrypted description.
   * @param lastModified The new modification date.
   * @param hmac The HMAC for the complete updated video metadata.
   */
  changeVideosDescriptionByVideoId({ videoId, description, lastModified, hmac }: { videoId: string; description: string; lastModified: Date; hmac: string }): Promise<void>;

  /**
   * Changes a videos metadata, matched by its videoId
   * @param videoId The id of the video to be changed
   * @param metadata The new metadata
   * @param lastModified The new lastModified date
   * @param expectedHmac If provided, reject stale writes atomically with DatabaseConflictError.
   * @param hmac The new hmac
   */
  changeVideosMetadataByVideoId({ videoId, metadata, lastModified, hmac, expectedHmac }: { videoId: string; metadata: Record<string, unknown>; lastModified: Date; hmac: string; expectedHmac?: string }): Promise<void>;

  /**
   * Atomically updates the selected file MIME types, lastModified and hmac for an existing video.
   * Omitted MIME types and unrelated metadata are preserved. Missing videos are left unchanged.
   */
  changeVideosMimetypesByVideoId({ videoId, videoMimeType, thumbnailMimeType, lastModified, hmac }: { videoId: string; videoMimeType?: string; thumbnailMimeType?: string; lastModified: Date; hmac: string }): Promise<void>;

  /**
   * Atomically changes a video's recording date, lastModified and hmac, matched by videoId.
   * Missing videos are left unchanged; other attributes are preserved.
   * @param videoId The ID of the video to update.
   * @param recorded The new recording date.
   * @param lastModified The new modification date.
   * @param hmac The HMAC for the complete updated video metadata.
   */
  changeVideosRecordedByVideoId({ videoId, recorded, lastModified, hmac }: { videoId: string; recorded: Date; lastModified: Date; hmac: string }): Promise<void>;

  /**
   * Finds one video by its videoId
   * @param videoId The id of the video to be found
   */
  findOneVideoByVideoId({ videoId }: { videoId: string }): Promise<Video | null>;

  /**
   * Finds all video changes, including deletion tombstones, lastModified since
   * @param since The date since you want the videos from
   */
  findManyVideosLastModified({ since }: { since: Date }): Promise<Video[]>;

  /**
   * Finds all video records, including deletion tombstones.
   */
  findAllVideos(): Promise<Video[]>;

  /**
   * Atomically replaces an existing active video with a permanent deletion tombstone.
   * Sets deleted=true; clears title, description, MIME types and hmac; sets meta={} and recorded=new Date(0).
   * Stores the supplied lastModified. Missing and already deleted videos are unchanged.
   * Tombstones have no valid HMAC and must not be decrypted or treated as verified content.
   * This does not remove files or comments; VideoService coordinates that cleanup.
   */
  deleteVideoByVideoId({ videoId, lastModified }: { videoId: string; lastModified: Date }): Promise<void>;

  /**
   * Posts a comment
   * @param comment The comment to be posted
   * @throws DatabaseConflictError if an adapter's uniqueness constraint is violated.
   */
  postComment(comment: Comment): Promise<void>;

  /**
   * Changes the content of a comment, matched by commentId and userId
   * @param commentId The id of the comment to be changed
   * @param userId The id of the user the comment belongs to
   * @param content The new content
   * @param lastModified The new lastModified date
   * @param hmac The new hmac
   */
  changeCommentsContentByCommentIdAndUserId({ commentId, userId, content, lastModified, hmac }: { commentId: string; userId: string; content: string; lastModified: Date; hmac: string }): Promise<void>;

  /**
   * Changes the content of a comment, matched by commentId
   * @param commentId The id of the comment to be changed
   * @param content The new content
   * @param lastModified The new lastModified date
   * @param hmac The new hmac
   */
  changeCommentsContentByCommentId({ commentId, content, lastModified, hmac }: { commentId: string; content: string; lastModified: Date; hmac: string }): Promise<void>;

  /**
   * Sets deleted to true and content to an empty string, matched by commentId.
   * @param commentId The id of the comment to be changed
   */
  markCommentAsDeletedByCommentId({ commentId }: { commentId: string }): Promise<void>;

  /**
   * Sets deleted to true and content to an empty string, matched by commentId and userId.
   * @param commentId The id of the comment to be changed
   * @param userId The id of the user the comment belongs to
   */
  markCommentAsDeletedByCommentIdAndUserId({ commentId, userId }: { commentId: string; userId: string }): Promise<void>;

  /**
   * Sets deleted to true and content to an empty string for all comments matched by the user's ID.
   * @param userId The id of the comments from which the comments are to be marked as deleted
   */
  markCommentsAsDeletedByUserId({ userId }: { userId: string }): Promise<void>;

  /**
   * Deletes comments, matched by belonging video's ID
   * @param videoId The id of the video from which the comments are to be deleted
   */
  deleteCommentsByVideoId({ videoId }: { videoId: string }): Promise<void>;

  /**
   * Finds comments, matched by videoId, sorted by created, paginated using cursor pagination
   * @param videoId The id of the video to find the comments from
   * @param paginationCursor The cursor returned by the previous request, or an empty string for the first page
   * @param paginationSize The desired page size
   * @returns The comments and an opaque cursor for the next page, or an empty string if there is no next page.
   */
  findManyCommentsByVideoIdSortedByCreatedDescPaginated({ videoId, paginationCursor, paginationSize }: { videoId: string; paginationCursor: string; paginationSize: number }): Promise<[Comment[], string]>;

  /**
   * Finds a comment by its id
   * @param commentId The id of the comment to be found
   */
  findOneCommentByCommentId({ commentId }: { commentId: string }): Promise<Comment | null>;

  /**
   * Increases the count of failed login attempts for a username.
   * The count is created if it not already exists.
   * @param username The username to increase the count for
   * @param lastAttempt The date of the last failed login attempt
   */
  increaseAttemptsCountByUsername({ username, lastAttempt }: { username: string; lastAttempt: Date }): Promise<void>;

  /**
   * Updates the time of an existing failed login attempt counter without incrementing it.
   * Does nothing if the username has no counter.
   * @param username The username whose lock period should restart.
   * @param lastAttempt The time of the blocked login attempt.
   */
  changeAttemptsLastAttemptByUsername({ username, lastAttempt }: { username: string; lastAttempt: Date }): Promise<void>;

  /**
   * Clears the count of failed login attempts for a username.
   * It will be deleted
   * @param username The username to clear the count for
   */
  clearAttemptsCountByUsername({ username }: { username: string }): Promise<void>;

  /**
   * Finds the count of failed login attempts for a username.
   * @param username The username to find the count for
   */
  findOneAttemptsCountByUsername({ username }: { username: string }): Promise<AttemptsCount | null>;
}

export { DatabaseAdapter };
