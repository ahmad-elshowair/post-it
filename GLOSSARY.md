# Post-It

A social platform where people publish posts, pass other people's posts on, react, follow each other and write to each other directly, while moderators and administrators keep it usable. This glossary fixes the words the specs, the tests and the code share, so that one thing has one name; each definition repeats the spec that fixed the term.

## Language

### People and accounts

**User**:
A person who has registered and signs in with an email and a password.
_Avoid_: member, account holder

**User name**:
The identifier a person chooses at registration. Others read a user's profile through it, so it may contain letters, digits, underscore and hyphen only, and it is never rewritten (spec 015).
_Avoid_: username, handle, login

**First name, last name**:
The display names a person gives at registration. They are stored as typed and may contain any character (spec 015).

**Suspended account**:
An account that holds the `banned` role. It cannot sign in, and that role overrides every other role the account holds (specs 005, 015).
_Avoid_: banned user, blocked account (the role itself keeps its name `banned`)

**Role**:
A named set of permissions. Five are built in and cannot be deleted: `user`, `moderator`, `admin`, `super_admin` and `banned`; super admins can add more (spec 005).

**Role assignment**:
The link between one user and one role. A user holds each role at most once (spec 005).

**Holder**:
A user who currently holds a given role. "The last active super admin" means the last holder of `super_admin` in the whole system who is not also a suspended account (`banned`), not one user's last assignment (spec 015).

**Super admin**:
A holder of the `super_admin` role, the only role that can manage and assign roles. The system always keeps at least one active holder across role revocation, account deletion, and suspension (specs 005, 015).

**Password hash**:
What the server keeps for a password. It never leaves the server: no response carries it, whatever else a response carries about a user (spec 015).

### Content and its numbers

**Post**:
What a user publishes: a description and, optionally, one image.

**Tag**:
A label attached to a post. A tag's counter says how many posts carry it.

**Share**:
A record that a user passed another user's post on at one instant, with optional commentary of up to 280 characters. It links to the original post and is not a copy, and a user can share a post once (spec 011).
_Avoid_: repost, quote post (a share is a quote post only when it has commentary)

**Unified feed**:
The list a signed-in user sees first: the posts of the users they follow and the shares of the users they follow, interleaved in one order. A profile timeline holds one user's own posts and shares in the same order (spec 011).
_Avoid_: home feed, news feed, timeline (for the unified feed alone)

**Activity time**:
The instant the unified feed orders an item by. For a share it is the instant of the share; for a post it is the post's update time. Likes, bookmarks, and counter triggers do not alter a post's update time, so it strictly reflects creation and content edits (specs 011, 015).

**Like**:
A user's reaction to a post. A user can like a post once, and liking it does not change the post's update time (spec 015).

**Bookmark**:
A post a user saved to return to. Each user has one flat list of bookmarks (spec 004).

**Comment**:
A user's written response to a post.

**Reply**:
A comment on a comment. It counts toward the post's comment counter, and deleting the comment it answers removes it too.

**Follow**:
A link from one user, the follower, to another, the followed user. It puts the followed user's posts and shares into the follower's unified feed.

**Follower, following**:
A user's followers are the users who follow them; a user's followings are the users they follow.

**Counter**:
A number stored on one row that says how many rows refer to it: a post's likes, comments, bookmarks and shares, a user's followers and followings, a tag's posts. A counter is true when it equals the number of those rows, however they were removed (spec 015).
_Avoid_: count (alone), stats

**Hard delete**:
Removing the record itself. Deleting an account is a hard delete: its posts, likes, comments, bookmarks and follows go with it, and only its direct messages stay, under a placeholder (spec 015).
_Avoid_: delete (alone), purge

### Direct messages

**Direct message**:
A private message from one user to one other user: text, optionally one image, and optionally a link preview (spec 012).
_Avoid_: DM (in prose), chat message

**Conversation**:
The direct messages exchanged between two users, shown to each of them as one inbox entry with an unread count (spec 012).

**Message request**:
A direct message from a user the recipient does not follow. It waits apart from the inbox until the recipient accepts it, which moves the conversation into the inbox, or declines it (spec 012).

**Link preview**:
The title, description, thumbnail and site name the server fetches for the first address in a message's text. It is cached once per address and shared by every message that names the same address (spec 012).

**Soft delete**:
Hiding a direct message from the one user who deleted it. The message stays visible to the other user (spec 012).
_Avoid_: hide, dismiss

**Block**:
A record that one user has blocked another. While it exists neither can send the other a direct message; the blocker can revoke it, and it deletes no message history (spec 012).

### Moderation

**Report**:
A user's complaint about a post, a comment or a user profile, with a reason and an optional description, placed in a queue for moderators and administrators (spec 008).

**Audit record**:
An immutable entry for one change of state: who made it, what changed, to which record, and the values before and after (spec 006).

### Files and responses

**Stored file name**:
The name the server gives an uploaded file: a random identifier and the extension its bytes verify as. The name the client sent is never kept (spec 015).
_Avoid_: file name (alone), filename

**Envelope**:
The fixed shape of every response: `success` always, `message` on every error, and the detail field of the part of the server that produced it (spec 015, the reading of Article V).
_Avoid_: response format, response shape

### Testing

**Known gap**:
A behavior the suite knows is wrong and, by a decision, does not fix yet (spec 014).

**Pin test**:
A clearly named test that asserts a known gap as it is today, so that the gap stays visible until a spec fixes it (spec 014).
_Avoid_: characterization test, snapshot test

**Measured set**:
The files of one layer whose coverage the coverage command holds to that layer's threshold. A file joins when tests for its behavior exist and never leaves to make the check pass (spec 014).

**Coverage baseline**:
The lowest coverage a layer may have, met on lines, statements, functions and branches alike: 90 % for utilities, 80 % for models and 70 % for controllers at the start. A baseline only rises (spec 014).
