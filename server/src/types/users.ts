export type TUser = {
  user_id?: string;
  user_name: string;
  email: string;
  password: string;
  picture?: string;
  cover?: string;
  is_admin?: boolean;
  bio?: string;
  city?: string;
  home_town?: string;
  created_at?: Date;
  updated_at?: Date;
  first_name: string;
  last_name: string;
  is_online?: boolean;
  number_of_followers?: number;
  number_of_followings?: number;
  marital_status?: string;
};

/** A user as the API returns the row to its own holder: no password hash. */
export type TSafeUser = Omit<TUser, 'password'>;

/** A user as the API returns the row to any other signed-in user: no password hash and no email address. */
export type TPublicUser = Omit<TUser, 'password' | 'email'>;

/** What the profile update accepts: the columns it may set, plus the proof of the current password. */
export type TUpdateUserInput = Partial<TUser> & { current_password?: string };

export type TLoginCredentials = Pick<TUser, 'email' | 'password'>;

export type TUnknownUser = Pick<
  TUser,
  'user_id' | 'picture' | 'first_name' | 'last_name' | 'user_name'
>;

export type TFriend = Pick<
  TUser,
  | 'user_id'
  | 'user_name'
  | 'picture'
  | 'first_name'
  | 'last_name'
  | 'is_online'
  | 'number_of_followers'
  | 'number_of_followings'
  | 'bio'
  | 'marital_status'
>;

export type TRegisterCredentials = Omit<
  TUser,
  | 'user_id'
  | 'created_at'
  | 'updated_at'
  | 'picture'
  | 'cover'
  | 'is_admin'
  | 'number_of_followers'
  | 'number_of_followings'
  | 'marital_status'
  | 'home_town'
  | 'city'
  | 'bio'
>;
export type TOnlineUser = {
  user_id?: string;
  first_name?: string;
  picture?: string;
};
