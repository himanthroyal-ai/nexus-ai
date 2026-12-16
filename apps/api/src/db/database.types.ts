export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      agent_runs: {
        Row: {
          conversation_id: string;
          created_at: string;
          error_code: string | null;
          finished_at: string | null;
          goal: string;
          id: string;
          iterations: number;
          max_iterations: number;
          memory_ids: string[];
          message_id: string | null;
          owner_id: string;
          passage_ids: string[];
          plan: Json | null;
          started_at: string;
          state: Json | null;
          status: string;
          tool_calls: number;
          trace_id: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          conversation_id: string;
          created_at?: string;
          error_code?: string | null;
          finished_at?: string | null;
          goal: string;
          id?: string;
          iterations?: number;
          max_iterations?: number;
          memory_ids?: string[];
          message_id?: string | null;
          owner_id: string;
          passage_ids?: string[];
          plan?: Json | null;
          started_at?: string;
          state?: Json | null;
          status?: string;
          tool_calls?: number;
          trace_id?: string | null;
          updated_at?: string;
        };
        Update: {
          conversation_id?: string;
          created_at?: string;
          error_code?: string | null;
          finished_at?: string | null;
          goal?: string;
          id?: string;
          iterations?: number;
          max_iterations?: number;
          memory_ids?: string[];
          message_id?: string | null;
          owner_id?: string;
          passage_ids?: string[];
          plan?: Json | null;
          started_at?: string;
          state?: Json | null;
          status?: string;
          tool_calls?: number;
          trace_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'agent_runs_conversation_id_owner_id_fkey';
            columns: ['conversation_id', 'owner_id'];
            isOneToOne: false;
            referencedRelation: 'conversations';
            referencedColumns: ['id', 'owner_id'];
          },
          {
            foreignKeyName: 'agent_runs_message_id_owner_id_fkey';
            columns: ['message_id', 'owner_id'];
            isOneToOne: false;
            referencedRelation: 'messages';
            referencedColumns: ['id', 'owner_id'];
          },
        ];
      };
      attachments: {
        Row: {
          conversation_id: string | null;
          created_at: string;
          height: number | null;
          id: string;
          mime_type: string;
          owner_id: string;
          ready_at: string | null;
          size_bytes: number;
          status: string;
          storage_path: string;
          width: number | null;
        };
        ComputedFields: never;
        Insert: {
          conversation_id?: string | null;
          created_at?: string;
          height?: number | null;
          id?: string;
          mime_type: string;
          owner_id?: string;
          ready_at?: string | null;
          size_bytes: number;
          status?: string;
          storage_path: string;
          width?: number | null;
        };
        Update: {
          conversation_id?: string | null;
          created_at?: string;
          height?: number | null;
          id?: string;
          mime_type?: string;
          owner_id?: string;
          ready_at?: string | null;
          size_bytes?: number;
          status?: string;
          storage_path?: string;
          width?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: 'attachments_conversation_id_owner_id_fkey';
            columns: ['conversation_id', 'owner_id'];
            isOneToOne: false;
            referencedRelation: 'conversations';
            referencedColumns: ['id', 'owner_id'];
          },
        ];
      };
      audit_logs: {
        Row: {
          action: string;
          actor_id: string | null;
          created_at: string;
          id: number;
          ip_hash: string | null;
          metadata: NonNullable<Json>;
          target_id: string | null;
          target_type: string | null;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          actor_id?: string | null;
          created_at?: string;
          id?: never;
          ip_hash?: string | null;
          metadata?: NonNullable<Json>;
          target_id?: string | null;
          target_type?: string | null;
        };
        Update: {
          action?: string;
          actor_id?: string | null;
          created_at?: string;
          id?: never;
          ip_hash?: string | null;
          metadata?: NonNullable<Json>;
          target_id?: string | null;
          target_type?: string | null;
        };
        Relationships: [];
      };
      conversations: {
        Row: {
          active_leaf_id: string | null;
          archived_at: string | null;
          created_at: string;
          id: string;
          model_preference: string | null;
          owner_id: string;
          pinned: boolean;
          private_context: boolean;
          project_id: string | null;
          summary: string | null;
          summary_through_id: string | null;
          summary_token_count: number;
          title: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          active_leaf_id?: string | null;
          archived_at?: string | null;
          created_at?: string;
          id?: string;
          model_preference?: string | null;
          owner_id?: string;
          pinned?: boolean;
          private_context?: boolean;
          project_id?: string | null;
          summary?: string | null;
          summary_through_id?: string | null;
          summary_token_count?: number;
          title?: string;
          updated_at?: string;
        };
        Update: {
          active_leaf_id?: string | null;
          archived_at?: string | null;
          created_at?: string;
          id?: string;
          model_preference?: string | null;
          owner_id?: string;
          pinned?: boolean;
          private_context?: boolean;
          project_id?: string | null;
          summary?: string | null;
          summary_through_id?: string | null;
          summary_token_count?: number;
          title?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'conversations_active_leaf_fkey';
            columns: ['active_leaf_id', 'id'];
            isOneToOne: false;
            referencedRelation: 'messages';
            referencedColumns: ['id', 'conversation_id'];
          },
          {
            foreignKeyName: 'conversations_project_id_owner_id_fkey';
            columns: ['project_id', 'owner_id'];
            isOneToOne: false;
            referencedRelation: 'projects';
            referencedColumns: ['id', 'owner_id'];
          },
          {
            foreignKeyName: 'conversations_summary_through_fkey';
            columns: ['summary_through_id', 'id'];
            isOneToOne: false;
            referencedRelation: 'messages';
            referencedColumns: ['id', 'conversation_id'];
          },
        ];
      };
      document_chunks: {
        Row: {
          char_end: number | null;
          char_start: number | null;
          content: string;
          created_at: string;
          document_id: string;
          embedding: unknown;
          embedding_model: string | null;
          flagged: boolean;
          fts: unknown;
          fts_config: string;
          heading_path: string | null;
          id: string;
          ordinal: number;
          owner_id: string;
          page_end: number | null;
          page_start: number | null;
          token_count: number | null;
        };
        ComputedFields: never;
        Insert: {
          char_end?: number | null;
          char_start?: number | null;
          content: string;
          created_at?: string;
          document_id: string;
          embedding?: unknown;
          embedding_model?: string | null;
          flagged?: boolean;
          fts?: never;
          fts_config?: string;
          heading_path?: string | null;
          id?: string;
          ordinal: number;
          owner_id?: string;
          page_end?: number | null;
          page_start?: number | null;
          token_count?: number | null;
        };
        Update: {
          char_end?: number | null;
          char_start?: number | null;
          content?: string;
          created_at?: string;
          document_id?: string;
          embedding?: unknown;
          embedding_model?: string | null;
          flagged?: boolean;
          fts?: never;
          fts_config?: string;
          heading_path?: string | null;
          id?: string;
          ordinal?: number;
          owner_id?: string;
          page_end?: number | null;
          page_start?: number | null;
          token_count?: number | null;
        };
        Relationships: [
          {
            foreignKeyName: 'document_chunks_document_id_owner_id_fkey';
            columns: ['document_id', 'owner_id'];
            isOneToOne: false;
            referencedRelation: 'documents';
            referencedColumns: ['id', 'owner_id'];
          },
        ];
      };
      documents: {
        Row: {
          batch_claimed_until: string | null;
          chunk_count: number;
          created_at: string;
          error: string | null;
          filename: string;
          flagged_chunks: number;
          fts_config: string;
          id: string;
          language: string | null;
          mime_type: string;
          owner_id: string;
          page_count: number | null;
          parser: string | null;
          sha256: string;
          size_bytes: number;
          status: string;
          storage_path: string | null;
          title: string;
          token_count: number;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          batch_claimed_until?: string | null;
          chunk_count?: number;
          created_at?: string;
          error?: string | null;
          filename: string;
          flagged_chunks?: number;
          fts_config?: string;
          id?: string;
          language?: string | null;
          mime_type: string;
          owner_id?: string;
          page_count?: number | null;
          parser?: string | null;
          sha256: string;
          size_bytes: number;
          status?: string;
          storage_path?: string | null;
          title: string;
          token_count?: number;
          updated_at?: string;
        };
        Update: {
          batch_claimed_until?: string | null;
          chunk_count?: number;
          created_at?: string;
          error?: string | null;
          filename?: string;
          flagged_chunks?: number;
          fts_config?: string;
          id?: string;
          language?: string | null;
          mime_type?: string;
          owner_id?: string;
          page_count?: number | null;
          parser?: string | null;
          sha256?: string;
          size_bytes?: number;
          status?: string;
          storage_path?: string | null;
          title?: string;
          token_count?: number;
          updated_at?: string;
        };
        Relationships: [];
      };
      knowledge_base_documents: {
        Row: {
          added_at: string;
          document_id: string;
          knowledge_base_id: string;
          owner_id: string;
        };
        ComputedFields: never;
        Insert: {
          added_at?: string;
          document_id: string;
          knowledge_base_id: string;
          owner_id?: string;
        };
        Update: {
          added_at?: string;
          document_id?: string;
          knowledge_base_id?: string;
          owner_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'knowledge_base_documents_document_id_owner_id_fkey';
            columns: ['document_id', 'owner_id'];
            isOneToOne: false;
            referencedRelation: 'documents';
            referencedColumns: ['id', 'owner_id'];
          },
          {
            foreignKeyName: 'knowledge_base_documents_knowledge_base_id_owner_id_fkey';
            columns: ['knowledge_base_id', 'owner_id'];
            isOneToOne: false;
            referencedRelation: 'knowledge_bases';
            referencedColumns: ['id', 'owner_id'];
          },
        ];
      };
      knowledge_bases: {
        Row: {
          created_at: string;
          description: string | null;
          id: string;
          name: string;
          owner_id: string;
          project_id: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          description?: string | null;
          id?: string;
          name: string;
          owner_id?: string;
          project_id?: string | null;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          description?: string | null;
          id?: string;
          name?: string;
          owner_id?: string;
          project_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'knowledge_bases_project_id_owner_id_fkey';
            columns: ['project_id', 'owner_id'];
            isOneToOne: false;
            referencedRelation: 'projects';
            referencedColumns: ['id', 'owner_id'];
          },
        ];
      };
      memory_items: {
        Row: {
          access_count: number;
          confidence: number;
          content: string;
          created_at: string;
          embedding: unknown;
          embedding_model: string | null;
          expires_at: string | null;
          id: string;
          importance: number;
          kind: string;
          last_accessed_at: string | null;
          owner_id: string;
          pinned: boolean;
          source_conversation_id: string | null;
          source_message_id: string | null;
          superseded_by: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          access_count?: number;
          confidence?: number;
          content: string;
          created_at?: string;
          embedding?: unknown;
          embedding_model?: string | null;
          expires_at?: string | null;
          id?: string;
          importance?: number;
          kind: string;
          last_accessed_at?: string | null;
          owner_id?: string;
          pinned?: boolean;
          source_conversation_id?: string | null;
          source_message_id?: string | null;
          superseded_by?: string | null;
          updated_at?: string;
        };
        Update: {
          access_count?: number;
          confidence?: number;
          content?: string;
          created_at?: string;
          embedding?: unknown;
          embedding_model?: string | null;
          expires_at?: string | null;
          id?: string;
          importance?: number;
          kind?: string;
          last_accessed_at?: string | null;
          owner_id?: string;
          pinned?: boolean;
          source_conversation_id?: string | null;
          source_message_id?: string | null;
          superseded_by?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'memory_items_source_conversation_id_owner_id_fkey';
            columns: ['source_conversation_id', 'owner_id'];
            isOneToOne: false;
            referencedRelation: 'conversations';
            referencedColumns: ['id', 'owner_id'];
          },
          {
            foreignKeyName: 'memory_items_source_message_id_owner_id_fkey';
            columns: ['source_message_id', 'owner_id'];
            isOneToOne: false;
            referencedRelation: 'messages';
            referencedColumns: ['id', 'owner_id'];
          },
          {
            foreignKeyName: 'memory_items_superseded_by_owner_id_fkey';
            columns: ['superseded_by', 'owner_id'];
            isOneToOne: false;
            referencedRelation: 'memory_items';
            referencedColumns: ['id', 'owner_id'];
          },
        ];
      };
      message_attachments: {
        Row: {
          attachment_id: string;
          message_id: string;
          owner_id: string;
          position: number;
        };
        ComputedFields: never;
        Insert: {
          attachment_id: string;
          message_id: string;
          owner_id: string;
          position: number;
        };
        Update: {
          attachment_id?: string;
          message_id?: string;
          owner_id?: string;
          position?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'message_attachments_attachment_id_owner_id_fkey';
            columns: ['attachment_id', 'owner_id'];
            isOneToOne: false;
            referencedRelation: 'attachments';
            referencedColumns: ['id', 'owner_id'];
          },
          {
            foreignKeyName: 'message_attachments_message_id_owner_id_fkey';
            columns: ['message_id', 'owner_id'];
            isOneToOne: false;
            referencedRelation: 'messages';
            referencedColumns: ['id', 'owner_id'];
          },
        ];
      };
      message_citations: {
        Row: {
          chunk_id: string | null;
          created_at: string;
          id: string;
          memory_id: string | null;
          message_id: string;
          ordinal: number;
          owner_id: string;
          quote: string | null;
          source_type: string;
          title: string | null;
          url: string | null;
          verified: boolean | null;
        };
        ComputedFields: never;
        Insert: {
          chunk_id?: string | null;
          created_at?: string;
          id?: string;
          memory_id?: string | null;
          message_id: string;
          ordinal: number;
          owner_id: string;
          quote?: string | null;
          source_type: string;
          title?: string | null;
          url?: string | null;
          verified?: boolean | null;
        };
        Update: {
          chunk_id?: string | null;
          created_at?: string;
          id?: string;
          memory_id?: string | null;
          message_id?: string;
          ordinal?: number;
          owner_id?: string;
          quote?: string | null;
          source_type?: string;
          title?: string | null;
          url?: string | null;
          verified?: boolean | null;
        };
        Relationships: [
          {
            foreignKeyName: 'message_citations_chunk_id_owner_id_fkey';
            columns: ['chunk_id', 'owner_id'];
            isOneToOne: false;
            referencedRelation: 'document_chunks';
            referencedColumns: ['id', 'owner_id'];
          },
          {
            foreignKeyName: 'message_citations_memory_fk';
            columns: ['memory_id', 'owner_id'];
            isOneToOne: false;
            referencedRelation: 'memory_items';
            referencedColumns: ['id', 'owner_id'];
          },
          {
            foreignKeyName: 'message_citations_message_id_owner_id_fkey';
            columns: ['message_id', 'owner_id'];
            isOneToOne: false;
            referencedRelation: 'messages';
            referencedColumns: ['id', 'owner_id'];
          },
        ];
      };
      message_feedback: {
        Row: {
          comment: string | null;
          created_at: string;
          id: string;
          message_id: string;
          owner_id: string;
          rating: number;
          reason: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          comment?: string | null;
          created_at?: string;
          id?: string;
          message_id: string;
          owner_id?: string;
          rating: number;
          reason?: string | null;
          updated_at?: string;
        };
        Update: {
          comment?: string | null;
          created_at?: string;
          id?: string;
          message_id?: string;
          owner_id?: string;
          rating?: number;
          reason?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'message_feedback_message_id_owner_id_fkey';
            columns: ['message_id', 'owner_id'];
            isOneToOne: true;
            referencedRelation: 'messages';
            referencedColumns: ['id', 'owner_id'];
          },
        ];
      };
      messages: {
        Row: {
          checks: Json | null;
          content: string;
          conversation_id: string;
          created_at: string;
          error_code: string | null;
          fallback_from: string | null;
          fallback_reason: string | null;
          fts: unknown;
          id: string;
          input_tokens: number | null;
          latency_ms: number | null;
          model: string | null;
          output_tokens: number | null;
          owner_id: string;
          parent_id: string | null;
          parts: NonNullable<Json>;
          provider: string | null;
          role: string;
          status: string;
          trace_id: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          checks?: Json | null;
          content?: string;
          conversation_id: string;
          created_at?: string;
          error_code?: string | null;
          fallback_from?: string | null;
          fallback_reason?: string | null;
          fts?: never;
          id?: string;
          input_tokens?: number | null;
          latency_ms?: number | null;
          model?: string | null;
          output_tokens?: number | null;
          owner_id?: string;
          parent_id?: string | null;
          parts?: NonNullable<Json>;
          provider?: string | null;
          role: string;
          status?: string;
          trace_id?: string | null;
          updated_at?: string;
        };
        Update: {
          checks?: Json | null;
          content?: string;
          conversation_id?: string;
          created_at?: string;
          error_code?: string | null;
          fallback_from?: string | null;
          fallback_reason?: string | null;
          fts?: never;
          id?: string;
          input_tokens?: number | null;
          latency_ms?: number | null;
          model?: string | null;
          output_tokens?: number | null;
          owner_id?: string;
          parent_id?: string | null;
          parts?: NonNullable<Json>;
          provider?: string | null;
          role?: string;
          status?: string;
          trace_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'messages_conversation_id_owner_id_fkey';
            columns: ['conversation_id', 'owner_id'];
            isOneToOne: false;
            referencedRelation: 'conversations';
            referencedColumns: ['id', 'owner_id'];
          },
          {
            foreignKeyName: 'messages_parent_id_conversation_id_fkey';
            columns: ['parent_id', 'conversation_id'];
            isOneToOne: false;
            referencedRelation: 'messages';
            referencedColumns: ['id', 'conversation_id'];
          },
        ];
      };
      model_providers: {
        Row: {
          created_at: string;
          data_policy: string;
          display_name: string;
          enabled: boolean;
          id: string;
          notes: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          data_policy: string;
          display_name: string;
          enabled?: boolean;
          id: string;
          notes?: string | null;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          data_policy?: string;
          display_name?: string;
          enabled?: boolean;
          id?: string;
          notes?: string | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      model_switches: {
        Row: {
          changed_at: string;
          changed_by: string | null;
          enabled: boolean;
          model_id: string;
        };
        ComputedFields: never;
        Insert: {
          changed_at?: string;
          changed_by?: string | null;
          enabled: boolean;
          model_id: string;
        };
        Update: {
          changed_at?: string;
          changed_by?: string | null;
          enabled?: boolean;
          model_id?: string;
        };
        Relationships: [];
      };
      model_usage: {
        Row: {
          created_at: string;
          fallback_from: string | null;
          id: number;
          input_tokens: number;
          latency_ms: number | null;
          model_id: string;
          outcome: string;
          output_tokens: number;
          owner_id: string | null;
          provider_id: string;
          purpose: string;
          trace_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          fallback_from?: string | null;
          id?: never;
          input_tokens?: number;
          latency_ms?: number | null;
          model_id: string;
          outcome: string;
          output_tokens?: number;
          owner_id?: string | null;
          provider_id: string;
          purpose: string;
          trace_id?: string | null;
        };
        Update: {
          created_at?: string;
          fallback_from?: string | null;
          id?: never;
          input_tokens?: number;
          latency_ms?: number | null;
          model_id?: string;
          outcome?: string;
          output_tokens?: number;
          owner_id?: string | null;
          provider_id?: string;
          purpose?: string;
          trace_id?: string | null;
        };
        Relationships: [];
      };
      model_usage_daily: {
        Row: {
          day: string;
          errors: number;
          input_tokens: number;
          model_id: string;
          output_tokens: number;
          p50_latency_ms: number | null;
          p95_latency_ms: number | null;
          provider_id: string;
          purpose: string;
          requests: number;
        };
        ComputedFields: never;
        Insert: {
          day: string;
          errors?: number;
          input_tokens?: number;
          model_id: string;
          output_tokens?: number;
          p50_latency_ms?: number | null;
          p95_latency_ms?: number | null;
          provider_id: string;
          purpose: string;
          requests?: number;
        };
        Update: {
          day?: string;
          errors?: number;
          input_tokens?: number;
          model_id?: string;
          output_tokens?: number;
          p50_latency_ms?: number | null;
          p95_latency_ms?: number | null;
          provider_id?: string;
          purpose?: string;
          requests?: number;
        };
        Relationships: [];
      };
      models: {
        Row: {
          capabilities: string[];
          context_window: number;
          created_at: string;
          display_name: string;
          enabled: boolean;
          free_limits: NonNullable<Json>;
          id: string;
          max_output_tokens: number | null;
          provider_id: string;
          tier: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          capabilities?: string[];
          context_window: number;
          created_at?: string;
          display_name: string;
          enabled?: boolean;
          free_limits?: NonNullable<Json>;
          id: string;
          max_output_tokens?: number | null;
          provider_id: string;
          tier: string;
          updated_at?: string;
        };
        Update: {
          capabilities?: string[];
          context_window?: number;
          created_at?: string;
          display_name?: string;
          enabled?: boolean;
          free_limits?: NonNullable<Json>;
          id?: string;
          max_output_tokens?: number | null;
          provider_id?: string;
          tier?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'models_provider_id_fkey';
            columns: ['provider_id'];
            isOneToOne: false;
            referencedRelation: 'model_providers';
            referencedColumns: ['id'];
          },
        ];
      };
      profiles: {
        Row: {
          age_confirmed_at: string | null;
          avatar_url: string | null;
          created_at: string;
          display_name: string | null;
          id: string;
          onboarded_at: string | null;
          terms_accepted_at: string | null;
          terms_version: string | null;
          timezone: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          age_confirmed_at?: string | null;
          avatar_url?: string | null;
          created_at?: string;
          display_name?: string | null;
          id: string;
          onboarded_at?: string | null;
          terms_accepted_at?: string | null;
          terms_version?: string | null;
          timezone?: string | null;
          updated_at?: string;
        };
        Update: {
          age_confirmed_at?: string | null;
          avatar_url?: string | null;
          created_at?: string;
          display_name?: string | null;
          id?: string;
          onboarded_at?: string | null;
          terms_accepted_at?: string | null;
          terms_version?: string | null;
          timezone?: string | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      projects: {
        Row: {
          archived_at: string | null;
          created_at: string;
          description: string | null;
          id: string;
          instructions: string | null;
          name: string;
          owner_id: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          archived_at?: string | null;
          created_at?: string;
          description?: string | null;
          id?: string;
          instructions?: string | null;
          name: string;
          owner_id?: string;
          updated_at?: string;
        };
        Update: {
          archived_at?: string | null;
          created_at?: string;
          description?: string | null;
          id?: string;
          instructions?: string | null;
          name?: string;
          owner_id?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      tool_definitions: {
        Row: {
          created_at: string;
          description: string;
          enabled: boolean;
          id: string;
          input_schema: NonNullable<Json>;
          permission: string;
          requires_approval: boolean;
          updated_at: string;
          version: number;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          description: string;
          enabled?: boolean;
          id: string;
          input_schema?: NonNullable<Json>;
          permission: string;
          requires_approval?: boolean;
          updated_at?: string;
          version?: number;
        };
        Update: {
          created_at?: string;
          description?: string;
          enabled?: boolean;
          id?: string;
          input_schema?: NonNullable<Json>;
          permission?: string;
          requires_approval?: boolean;
          updated_at?: string;
          version?: number;
        };
        Relationships: [];
      };
      tool_executions: {
        Row: {
          action: string | null;
          approved_at: string | null;
          call_id: string | null;
          created_at: string;
          error: string | null;
          error_code: string | null;
          id: string;
          input: NonNullable<Json>;
          kind: string;
          latency_ms: number | null;
          output: Json | null;
          owner_id: string;
          run_id: string;
          status: string;
          step: number;
          summary: string | null;
          tool_id: string | null;
          tool_name: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          action?: string | null;
          approved_at?: string | null;
          call_id?: string | null;
          created_at?: string;
          error?: string | null;
          error_code?: string | null;
          id?: string;
          input?: NonNullable<Json>;
          kind?: string;
          latency_ms?: number | null;
          output?: Json | null;
          owner_id: string;
          run_id: string;
          status?: string;
          step: number;
          summary?: string | null;
          tool_id?: string | null;
          tool_name?: string | null;
          updated_at?: string;
        };
        Update: {
          action?: string | null;
          approved_at?: string | null;
          call_id?: string | null;
          created_at?: string;
          error?: string | null;
          error_code?: string | null;
          id?: string;
          input?: NonNullable<Json>;
          kind?: string;
          latency_ms?: number | null;
          output?: Json | null;
          owner_id?: string;
          run_id?: string;
          status?: string;
          step?: number;
          summary?: string | null;
          tool_id?: string | null;
          tool_name?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'tool_executions_run_id_owner_id_fkey';
            columns: ['run_id', 'owner_id'];
            isOneToOne: false;
            referencedRelation: 'agent_runs';
            referencedColumns: ['id', 'owner_id'];
          },
          {
            foreignKeyName: 'tool_executions_tool_id_fkey';
            columns: ['tool_id'];
            isOneToOne: false;
            referencedRelation: 'tool_definitions';
            referencedColumns: ['id'];
          },
        ];
      };
      user_daily_usage: {
        Row: {
          chunks_indexed: number;
          day: string;
          documents_ingested: number;
          images_uploaded: number;
          messages: number;
          speech_seconds: number;
          tokens: number;
          user_id: string;
          web_searches: number;
        };
        ComputedFields: never;
        Insert: {
          chunks_indexed?: number;
          day: string;
          documents_ingested?: number;
          images_uploaded?: number;
          messages?: number;
          speech_seconds?: number;
          tokens?: number;
          user_id: string;
          web_searches?: number;
        };
        Update: {
          chunks_indexed?: number;
          day?: string;
          documents_ingested?: number;
          images_uploaded?: number;
          messages?: number;
          speech_seconds?: number;
          tokens?: number;
          user_id?: string;
          web_searches?: number;
        };
        Relationships: [];
      };
      user_preferences: {
        Row: {
          allow_training_providers: boolean;
          created_at: string;
          custom_instructions: string;
          default_model: string;
          memory_auto_extract: boolean;
          memory_enabled: boolean;
          preferred_language: string;
          response_style: string;
          theme: string;
          updated_at: string;
          user_id: string;
          web_search_default: boolean;
        };
        ComputedFields: never;
        Insert: {
          allow_training_providers?: boolean;
          created_at?: string;
          custom_instructions?: string;
          default_model?: string;
          memory_auto_extract?: boolean;
          memory_enabled?: boolean;
          preferred_language?: string;
          response_style?: string;
          theme?: string;
          updated_at?: string;
          user_id: string;
          web_search_default?: boolean;
        };
        Update: {
          allow_training_providers?: boolean;
          created_at?: string;
          custom_instructions?: string;
          default_model?: string;
          memory_auto_extract?: boolean;
          memory_enabled?: boolean;
          preferred_language?: string;
          response_style?: string;
          theme?: string;
          updated_at?: string;
          user_id?: string;
          web_search_default?: boolean;
        };
        Relationships: [];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      account_deleted: { Args: { p_user_id: string }; Returns: Json };
      admin_database_size: { Args: Record<PropertyKey, never>; Returns: number };
      admin_model_stats: { Args: { p_days?: number }; Returns: Json };
      agent_checkpoint: {
        Args: {
          p_answer?: string;
          p_owner_id: string;
          p_run: Json;
          p_run_id: string;
          p_steps?: Json;
        };
        Returns: string;
      };
      agent_cleanup: { Args: { p_limit?: number }; Returns: Json };
      attachment_cleanup: { Args: { p_limit?: number }; Returns: Json };
      before_user_created_hook: { Args: { event: Json }; Returns: Json };
      begin_regenerate: {
        Args: { p_assistant_id: string; p_capacity_left?: number; p_conversation_id: string };
        Returns: Json;
      };
      begin_turn: {
        Args: {
          p_attachment_ids?: string[];
          p_capacity_left?: number;
          p_content: string;
          p_conversation_id: string;
          p_embedding_model?: string;
          p_parent_id: string;
          p_query_embedding?: unknown;
        };
        Returns: Json;
      };
      claim_document_chunks: {
        Args: { p_document_id: string; p_ordinals: number[]; p_owner_id: string };
        Returns: Json;
      };
      claim_speech: { Args: { p_owner_id: string; p_seconds: number }; Returns: Json };
      claim_web_search: { Args: { p_capacity_left?: number; p_owner_id: string }; Returns: number };
      complete_onboarding: {
        Args: {
          p_display_name?: string;
          p_owner_id: string;
          p_terms_version: string;
          p_timezone?: string;
        };
        Returns: {
          age_confirmed_at: string | null;
          avatar_url: string | null;
          created_at: string;
          display_name: string | null;
          id: string;
          onboarded_at: string | null;
          terms_accepted_at: string | null;
          terms_version: string | null;
          timezone: string | null;
          updated_at: string;
        };
        SetofOptions: {
          from: '*';
          to: 'profiles';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      create_attachment: {
        Args: { p_mime_type: string; p_owner_id: string; p_size_bytes: number };
        Returns: Json;
      };
      create_document: {
        Args: {
          p_chunk_count: number;
          p_filename: string;
          p_fts_config: string;
          p_language: string;
          p_mime_type: string;
          p_owner_id: string;
          p_page_count: number;
          p_parser: string;
          p_sha256: string;
          p_size_bytes: number;
          p_title: string;
          p_token_count: number;
        };
        Returns: Json;
      };
      custom_access_token_hook: { Args: { event: Json }; Returns: Json };
      daily_usage: { Args: { p_capacity_left?: number }; Returns: Json };
      delete_attachment: { Args: { p_attachment_id: string; p_owner_id: string }; Returns: string };
      delete_document: { Args: { p_document_id: string; p_owner_id: string }; Returns: string };
      document_cleanup: { Args: { p_limit?: number }; Returns: Json };
      export_my_data: { Args: Record<PropertyKey, never>; Returns: Json };
      fail_document: {
        Args: { p_document_id: string; p_error: string; p_owner_id: string };
        Returns: Json;
      };
      finalize_turn: {
        Args: {
          p_assistant_id: string;
          p_checks?: Json;
          p_citations?: Json;
          p_content: string;
          p_owner_id: string;
          p_private_context?: boolean;
          p_status: string;
          p_usage?: Json;
        };
        Returns: undefined;
      };
      finish_attachment: {
        Args: {
          p_attachment_id: string;
          p_height: number;
          p_owner_id: string;
          p_size_bytes: number;
          p_width: number;
        };
        Returns: Json;
      };
      finish_document: { Args: { p_document_id: string; p_owner_id: string }; Returns: Json };
      forget_memories: { Args: { p_memory_id?: string; p_owner_id: string }; Returns: number };
      get_thread: {
        Args: { p_leaf_id: string };
        Returns: {
          content: string;
          created_at: string;
          id: string;
          model: string;
          parent_id: string;
          parts: Json;
          provider: string;
          role: string;
          status: string;
        }[];
      };
      hybrid_search_chunks: {
        Args: {
          p_document_ids?: string[];
          p_embedding_model?: string;
          p_kb_ids?: string[];
          p_keyword_weight?: number;
          p_match_count?: number;
          p_query_embedding?: unknown;
          p_query_text: string;
          p_rrf_k?: number;
          p_semantic_weight?: number;
        };
        Returns: {
          char_end: number;
          char_start: number;
          chunk_id: string;
          content: string;
          document_id: string;
          document_title: string;
          flagged: boolean;
          heading_path: string;
          keyword_rank: number;
          language: string;
          mime_type: string;
          ordinal: number;
          page_end: number;
          page_start: number;
          score: number;
          semantic_rank: number;
          similarity: number;
          token_count: number;
        }[];
      };
      insert_document_chunks: {
        Args: { p_chunks: Json; p_document_id: string; p_model: string; p_owner_id: string };
        Returns: number;
      };
      invite_signup: { Args: { p_email: string }; Returns: string };
      match_memories: {
        Args: { p_count?: number; p_model: string; p_query: unknown };
        Returns: Json;
      };
      my_sessions: { Args: Record<PropertyKey, never>; Returns: Json };
      my_usage: { Args: { p_capacity_left?: number; p_days?: number }; Returns: Json };
      purge_expired_memories: { Args: Record<PropertyKey, never>; Returns: number };
      record_usage: {
        Args: { p_calls: Json; p_owner_id: string; p_trace_id: string };
        Returns: undefined;
      };
      release_document_chunks: {
        Args: { p_document_id: string; p_owner_id: string };
        Returns: undefined;
      };
      release_speech: {
        Args: { p_day: string; p_owner_id: string; p_seconds: number };
        Returns: undefined;
      };
      resume_agent_run: {
        Args: {
          p_conversation_id: string;
          p_decision?: string;
          p_owner_id: string;
          p_run_id: string;
        };
        Returns: Json;
      };
      rollup_usage: { Args: Record<PropertyKey, never>; Returns: Json };
      save_memories: {
        Args: {
          p_asked?: boolean;
          p_conversation_id: string;
          p_duplicate_similarity?: number;
          p_memories: Json;
          p_message_id: string;
          p_model: string;
          p_owner_id: string;
        };
        Returns: Json;
      };
      save_summary: {
        Args: {
          p_conversation_id: string;
          p_owner_id: string;
          p_summary: string;
          p_through_id: string;
          p_token_count: number;
        };
        Returns: undefined;
      };
      search_conversations: {
        Args: { p_limit?: number; p_query: string };
        Returns: {
          archived_at: string;
          created_at: string;
          id: string;
          model_preference: string;
          pinned: boolean;
          project_id: string;
          snippet: string;
          title: string;
          updated_at: string;
        }[];
      };
      session_ok: { Args: Record<PropertyKey, never>; Returns: boolean };
      switch_model: { Args: { p_enabled: boolean; p_model_id: string }; Returns: undefined };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, 'public'>];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    ? (DefaultSchema['Tables'] & DefaultSchema['Views'])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema['Tables'] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema['Tables'] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    keyof DefaultSchema['Enums'] | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums']
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums'][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema['Enums']
    ? DefaultSchema['Enums'][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    keyof DefaultSchema['CompositeTypes'] | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes']
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes'][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema['CompositeTypes']
    ? DefaultSchema['CompositeTypes'][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {},
  },
} as const;
