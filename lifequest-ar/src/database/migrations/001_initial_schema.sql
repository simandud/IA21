-- LifeQuest AR Database Schema
-- PostgreSQL Initial Migration

-- Enable extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "postgis";

-- Users table
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    email VARCHAR(255) UNIQUE NOT NULL,
    username VARCHAR(50) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    display_name VARCHAR(100),
    avatar_url TEXT,
    personality_type VARCHAR(20), -- adventurer, strategist, storyteller
    experience_points INTEGER DEFAULT 0,
    level INTEGER DEFAULT 1,
    premium_status BOOLEAN DEFAULT FALSE,
    premium_expires_at TIMESTAMP,
    last_location GEOGRAPHY(POINT, 4326),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    last_login TIMESTAMP,
    is_active BOOLEAN DEFAULT TRUE,
    email_verified BOOLEAN DEFAULT FALSE,
    phone_number VARCHAR(20),
    birth_date DATE,
    country_code VARCHAR(2),
    timezone VARCHAR(50),
    preferred_language VARCHAR(10) DEFAULT 'en',
    notification_preferences JSONB DEFAULT '{"email": true, "push": true, "sms": false}'::jsonb,
    privacy_settings JSONB DEFAULT '{"location_sharing": true, "profile_visibility": "public"}'::jsonb,
    total_distance_traveled FLOAT DEFAULT 0,
    total_quests_completed INTEGER DEFAULT 0,
    total_spent DECIMAL(10, 2) DEFAULT 0,
    referral_code VARCHAR(20) UNIQUE,
    referred_by UUID REFERENCES users(id)
);

CREATE INDEX idx_users_email ON users(email);
CREATE INDEX idx_users_username ON users(username);
CREATE INDEX idx_users_personality_type ON users(personality_type);
CREATE INDEX idx_users_premium_status ON users(premium_status);
CREATE INDEX idx_users_last_location ON users USING GIST(last_location);
CREATE INDEX idx_users_referral_code ON users(referral_code);

-- Personality assessments table
CREATE TABLE personality_assessments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    assessment_type VARCHAR(50) NOT NULL,
    questions JSONB NOT NULL,
    answers JSONB NOT NULL,
    results JSONB NOT NULL,
    adventurer_score INTEGER,
    strategist_score INTEGER,
    storyteller_score INTEGER,
    dominant_trait VARCHAR(20),
    completed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    version INTEGER DEFAULT 1
);

CREATE INDEX idx_personality_assessments_user_id ON personality_assessments(user_id);
CREATE INDEX idx_personality_assessments_completed_at ON personality_assessments(completed_at);

-- Quests table
CREATE TABLE quests (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    title VARCHAR(200) NOT NULL,
    description TEXT NOT NULL,
    story_context TEXT,
    quest_type VARCHAR(50) NOT NULL, -- location, puzzle, challenge, story, brand
    difficulty VARCHAR(20) NOT NULL, -- easy, medium, hard, expert
    personality_match VARCHAR(20), -- adventurer, strategist, storyteller, any
    location GEOGRAPHY(POINT, 4326) NOT NULL,
    radius_meters INTEGER DEFAULT 50,
    required_level INTEGER DEFAULT 1,
    experience_reward INTEGER NOT NULL,
    coin_reward INTEGER,
    item_rewards JSONB,
    time_limit_minutes INTEGER,
    prerequisites JSONB, -- Array of required quest IDs
    success_criteria JSONB NOT NULL,
    ai_generated BOOLEAN DEFAULT FALSE,
    ai_prompt TEXT,
    brand_partnership_id UUID,
    is_premium BOOLEAN DEFAULT FALSE,
    max_completions INTEGER, -- NULL for unlimited
    current_completions INTEGER DEFAULT 0,
    expiration_date TIMESTAMP,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    created_by UUID REFERENCES users(id),
    tags TEXT[],
    media_urls JSONB,
    ar_object_id UUID
);

CREATE INDEX idx_quests_location ON quests USING GIST(location);
CREATE INDEX idx_quests_quest_type ON quests(quest_type);
CREATE INDEX idx_quests_difficulty ON quests(difficulty);
CREATE INDEX idx_quests_personality_match ON quests(personality_match);
CREATE INDEX idx_quests_is_active ON quests(is_active);
CREATE INDEX idx_quests_brand_partnership_id ON quests(brand_partnership_id);
CREATE INDEX idx_quests_tags ON quests USING GIN(tags);

-- User quest progress table
CREATE TABLE user_quest_progress (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    quest_id UUID REFERENCES quests(id) ON DELETE CASCADE,
    status VARCHAR(20) NOT NULL, -- active, completed, failed, abandoned
    progress_data JSONB,
    started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP,
    last_updated TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    completion_time_seconds INTEGER,
    distance_traveled FLOAT,
    steps_taken INTEGER,
    hints_used INTEGER DEFAULT 0,
    rating INTEGER CHECK (rating >= 1 AND rating <= 5),
    feedback TEXT,
    UNIQUE(user_id, quest_id)
);

CREATE INDEX idx_user_quest_progress_user_id ON user_quest_progress(user_id);
CREATE INDEX idx_user_quest_progress_quest_id ON user_quest_progress(quest_id);
CREATE INDEX idx_user_quest_progress_status ON user_quest_progress(status);
CREATE INDEX idx_user_quest_progress_started_at ON user_quest_progress(started_at);

-- AR objects/skins table
CREATE TABLE ar_objects (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(100) NOT NULL,
    description TEXT,
    category VARCHAR(50) NOT NULL, -- character, weapon, pet, decoration, effect
    model_url TEXT NOT NULL,
    texture_url TEXT,
    animation_urls JSONB,
    thumbnail_url TEXT,
    price DECIMAL(10, 2),
    is_premium BOOLEAN DEFAULT FALSE,
    rarity VARCHAR(20), -- common, rare, epic, legendary
    unlock_criteria JSONB,
    brand_partnership_id UUID,
    is_available BOOLEAN DEFAULT TRUE,
    release_date TIMESTAMP,
    limited_quantity INTEGER,
    sold_quantity INTEGER DEFAULT 0,
    tags TEXT[],
    metadata JSONB,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_ar_objects_category ON ar_objects(category);
CREATE INDEX idx_ar_objects_is_premium ON ar_objects(is_premium);
CREATE INDEX idx_ar_objects_rarity ON ar_objects(rarity);
CREATE INDEX idx_ar_objects_tags ON ar_objects USING GIN(tags);

-- User inventory table
CREATE TABLE user_inventory (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    ar_object_id UUID REFERENCES ar_objects(id) ON DELETE CASCADE,
    acquired_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    acquisition_method VARCHAR(50), -- purchase, quest_reward, achievement, gift
    is_equipped BOOLEAN DEFAULT FALSE,
    quantity INTEGER DEFAULT 1,
    UNIQUE(user_id, ar_object_id)
);

CREATE INDEX idx_user_inventory_user_id ON user_inventory(user_id);
CREATE INDEX idx_user_inventory_ar_object_id ON user_inventory(ar_object_id);
CREATE INDEX idx_user_inventory_is_equipped ON user_inventory(is_equipped);

-- Transactions table
CREATE TABLE transactions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    transaction_type VARCHAR(50) NOT NULL, -- purchase, subscription, refund
    item_type VARCHAR(50), -- ar_skin, premium_subscription, quest_pack
    item_id UUID,
    amount DECIMAL(10, 2) NOT NULL,
    currency VARCHAR(3) DEFAULT 'USD',
    payment_method VARCHAR(50),
    payment_provider VARCHAR(50), -- stripe, paypal, etc
    payment_provider_id TEXT,
    status VARCHAR(20) NOT NULL, -- pending, completed, failed, refunded
    metadata JSONB,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP
);

CREATE INDEX idx_transactions_user_id ON transactions(user_id);
CREATE INDEX idx_transactions_status ON transactions(status);
CREATE INDEX idx_transactions_created_at ON transactions(created_at);
CREATE INDEX idx_transactions_payment_provider_id ON transactions(payment_provider_id);

-- Brand partnerships table
CREATE TABLE brand_partnerships (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    brand_name VARCHAR(100) NOT NULL,
    contact_email VARCHAR(255),
    contract_start_date DATE,
    contract_end_date DATE,
    commission_rate DECIMAL(5, 4), -- e.g., 0.15 for 15%
    total_revenue DECIMAL(12, 2) DEFAULT 0,
    total_impressions INTEGER DEFAULT 0,
    total_engagements INTEGER DEFAULT 0,
    logo_url TEXT,
    brand_color VARCHAR(7), -- Hex color
    campaign_objectives JSONB,
    target_audience JSONB,
    geographic_restrictions JSONB,
    status VARCHAR(20) DEFAULT 'active', -- active, paused, completed
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_brand_partnerships_status ON brand_partnerships(status);
CREATE INDEX idx_brand_partnerships_contract_end_date ON brand_partnerships(contract_end_date);

-- Achievements table
CREATE TABLE achievements (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(100) NOT NULL,
    description TEXT,
    icon_url TEXT,
    category VARCHAR(50), -- exploration, quests, social, collection
    criteria JSONB NOT NULL,
    reward_xp INTEGER,
    reward_items JSONB,
    rarity VARCHAR(20),
    is_secret BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_achievements_category ON achievements(category);
CREATE INDEX idx_achievements_rarity ON achievements(rarity);

-- User achievements table
CREATE TABLE user_achievements (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    achievement_id UUID REFERENCES achievements(id) ON DELETE CASCADE,
    unlocked_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    progress JSONB,
    UNIQUE(user_id, achievement_id)
);

CREATE INDEX idx_user_achievements_user_id ON user_achievements(user_id);
CREATE INDEX idx_user_achievements_achievement_id ON user_achievements(achievement_id);
CREATE INDEX idx_user_achievements_unlocked_at ON user_achievements(unlocked_at);

-- Leaderboards table
CREATE TABLE leaderboards (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    leaderboard_type VARCHAR(50) NOT NULL, -- global_xp, monthly_quests, region_distance
    score BIGINT NOT NULL,
    rank INTEGER,
    time_period VARCHAR(20), -- all_time, monthly, weekly, daily
    region VARCHAR(100),
    last_updated TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, leaderboard_type, time_period, region)
);

CREATE INDEX idx_leaderboards_leaderboard_type ON leaderboards(leaderboard_type);
CREATE INDEX idx_leaderboards_score ON leaderboards(score DESC);
CREATE INDEX idx_leaderboards_rank ON leaderboards(rank);
CREATE INDEX idx_leaderboards_time_period ON leaderboards(time_period);

-- Social connections table
CREATE TABLE social_connections (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    friend_id UUID REFERENCES users(id) ON DELETE CASCADE,
    status VARCHAR(20) NOT NULL, -- pending, accepted, blocked
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    accepted_at TIMESTAMP,
    CHECK (user_id != friend_id),
    UNIQUE(user_id, friend_id)
);

CREATE INDEX idx_social_connections_user_id ON social_connections(user_id);
CREATE INDEX idx_social_connections_friend_id ON social_connections(friend_id);
CREATE INDEX idx_social_connections_status ON social_connections(status);

-- Multiplayer sessions table
CREATE TABLE multiplayer_sessions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    session_name VARCHAR(100),
    session_type VARCHAR(50) NOT NULL, -- cooperative, competitive, raid
    quest_id UUID REFERENCES quests(id),
    max_players INTEGER DEFAULT 4,
    current_players INTEGER DEFAULT 0,
    status VARCHAR(20) NOT NULL, -- waiting, in_progress, completed
    location GEOGRAPHY(POINT, 4326),
    radius_meters INTEGER DEFAULT 100,
    created_by UUID REFERENCES users(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    started_at TIMESTAMP,
    ended_at TIMESTAMP,
    session_data JSONB
);

CREATE INDEX idx_multiplayer_sessions_status ON multiplayer_sessions(status);
CREATE INDEX idx_multiplayer_sessions_location ON multiplayer_sessions USING GIST(location);
CREATE INDEX idx_multiplayer_sessions_created_at ON multiplayer_sessions(created_at);

-- Multiplayer session participants table
CREATE TABLE multiplayer_participants (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    session_id UUID REFERENCES multiplayer_sessions(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    role VARCHAR(50),
    joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    left_at TIMESTAMP,
    performance_score INTEGER,
    contribution_data JSONB,
    UNIQUE(session_id, user_id)
);

CREATE INDEX idx_multiplayer_participants_session_id ON multiplayer_participants(session_id);
CREATE INDEX idx_multiplayer_participants_user_id ON multiplayer_participants(user_id);

-- Notifications table
CREATE TABLE notifications (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    notification_type VARCHAR(50) NOT NULL,
    title VARCHAR(200) NOT NULL,
    message TEXT NOT NULL,
    data JSONB,
    is_read BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    read_at TIMESTAMP,
    expires_at TIMESTAMP
);

CREATE INDEX idx_notifications_user_id ON notifications(user_id);
CREATE INDEX idx_notifications_is_read ON notifications(is_read);
CREATE INDEX idx_notifications_created_at ON notifications(created_at);

-- Analytics events table
CREATE TABLE analytics_events (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    event_type VARCHAR(50) NOT NULL,
    event_name VARCHAR(100) NOT NULL,
    properties JSONB,
    session_id VARCHAR(100),
    device_type VARCHAR(50),
    os VARCHAR(50),
    app_version VARCHAR(20),
    location GEOGRAPHY(POINT, 4326),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_analytics_events_user_id ON analytics_events(user_id);
CREATE INDEX idx_analytics_events_event_type ON analytics_events(event_type);
CREATE INDEX idx_analytics_events_event_name ON analytics_events(event_name);
CREATE INDEX idx_analytics_events_created_at ON analytics_events(created_at);
CREATE INDEX idx_analytics_events_session_id ON analytics_events(session_id);

-- Update timestamp trigger function
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ language 'plpgsql';

-- Apply update triggers
CREATE TRIGGER update_users_updated_at BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER update_quests_updated_at BEFORE UPDATE ON quests
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER update_ar_objects_updated_at BEFORE UPDATE ON ar_objects
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER update_brand_partnerships_updated_at BEFORE UPDATE ON brand_partnerships
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
