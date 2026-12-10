import AuthModel from '../models/auth.js';
import AuditModel from '../models/audit.js';
import BookmarkModel from '../models/bookmark.js';
import CommentModel from '../models/comments.js';
import FollowModel from '../models/follow.js';
import LikeModel from '../models/like.js';
import MessageModel from '../models/message.js';
import PostModel from '../models/post.js';
import RefreshTokenModel from '../models/refreshToken.js';
import ReportModel from '../models/report.js';
import SearchModel from '../models/search.js';
import ShareModel from '../models/share.js';
import TagModel from '../models/tag.js';
import UserModel from '../models/user.js';

const post_model = new PostModel();
const user_model = new UserModel();
const comment_model = new CommentModel();
const like_model = new LikeModel();
const follow_model = new FollowModel();
const auth_model = new AuthModel();
const refresh_token_model = new RefreshTokenModel();
const bookmark_model = new BookmarkModel();
const audit_model = new AuditModel();
const report_model = new ReportModel();
const search_model = new SearchModel();
const share_model = new ShareModel();
const tag_model = new TagModel();
const message_model = new MessageModel();

export {
  auth_model,
  audit_model,
  bookmark_model,
  comment_model,
  follow_model,
  like_model,
  message_model,
  post_model,
  refresh_token_model,
  report_model,
  search_model,
  share_model,
  tag_model,
  user_model,
};
