import { IOutboxEvent, IOutboxEventListenerProcess, OutboxEventListenerProcessStatus, OutboxEventStatus, OutboxEventType } from 'datacenter-lib-common-ts';
import { StringUtils } from 'fwork-jsts-common';
import { SequelizeUtils } from 'fwork-jsts-db';
import { CreateOptions, DataTypes, InferAttributes, InstanceDestroyOptions, InstanceUpdateOptions, Model, ModelDefined, Op, Sequelize } from 'sequelize';
import { uuidv7 } from 'uuidv7';

export class OutboxEventModel<
  TOutboxEvent extends IOutboxEvent<any, any> = IOutboxEvent,
  T = OutboxEventType,
> {
  modelName: string
  tableName: string
  channelName: string
  funcName: string
  triggerName: string
  indexName: string
  // eventTypes: T[] = [
  //   OutboxEventType.userCreated as T,
  //   OutboxEventType.userUpdated as T,
  //   OutboxEventType.workgroupCreated as T,
  //   OutboxEventType.workgroupRemoved as T,
  // ]
  eventTypes: T[]

  constructor(args: {
    sufix: string,
    eventTypes: T[]
  }) {
    // this.modelName = StringUtils.isNotEmpty(args?.sufix) ? `outboxEventModel_${args!.sufix}` : 'outboxEventModel'
    // this.tableName = StringUtils.isNotEmpty(args?.sufix) ? `outbox_events_${args!.sufix}` : 'outbox_events'
    // this.channelName = StringUtils.isNotEmpty(args?.sufix) ? `outbox_events_channel_${args!.sufix}` : 'outbox_events_channel'
    // this.funcName = StringUtils.isNotEmpty(args?.sufix) ? `notify_outbox_events_${args!.sufix}` : 'notify_outbox_events'
    // this.triggerName = StringUtils.isNotEmpty(args?.sufix) ? `trg_outbox_events_notify_${args!.sufix}` : 'trg_outbox_events_notify'
    // this.indexName = StringUtils.isNotEmpty(args?.sufix) ? `idx_o_e_ik_${args!.sufix}` : 'idx_o_e_ik'
    this.modelName = `outboxEventModel_${args!.sufix}`
    this.tableName = `outbox_events_${args!.sufix}`
    this.channelName = `outbox_events_channel_${args!.sufix}`
    this.funcName = `notify_outbox_events_${args!.sufix}`
    this.triggerName = `trg_outbox_events_notify_${args!.sufix}`
    this.indexName = `idx_o_e_ik_${args!.sufix}`
    this.eventTypes = args?.eventTypes
  }

  init = (
    sequelize: Sequelize,
  ) => {
    // https://chatgpt.com/share/6a88f009-5a50-83e9-9b7a-073e77883f6c
    // public define<M extends Model, TAttributes = Attributes<M>>
    // os dois generics têm papéis diferentes:
    // M: qual é o tipo/classe do Model que será retornado
    // TAttributes: quais são os atributos da tabela/model
    const model: ModelDefined<TOutboxEvent, TOutboxEvent> = sequelize.define<any, IOutboxEvent>(this.modelName, {
      id: {
        primaryKey: true,
        type: DataTypes.UUID,
        allowNull: false,
        unique: true,
        defaultValue: uuidv7
      },
      idempotencyKey: {
        type: DataTypes.STRING,
        allowNull: false,
        field: StringUtils.toSnakeCase('idempotencyKey' satisfies keyof IOutboxEvent)
      },
      eventType: {
        type: DataTypes.TEXT,
        allowNull: false,
        field: StringUtils.toSnakeCase('eventType' satisfies keyof IOutboxEvent),
        validate: {
          isIn: [this.eventTypes],
        },
      },
      payload: {
        type: DataTypes.JSONB,
        allowNull: false,
      },
      status: {
        type: DataTypes.TEXT,
        allowNull: false,
        defaultValue: OutboxEventStatus.valid,
        validate: {
          isIn: [[OutboxEventStatus.valid, OutboxEventStatus.canceled,]],
        },
      },
      createdAt: {
        type: DataTypes.DATE,
        allowNull: false,
        // defaultValue: DataTypes.NOW,
        defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
        field: StringUtils.toSnakeCase('createdAt' satisfies keyof IOutboxEvent),
      },
    }, {
      timestamps: false,
      tableName: this.tableName,
      // prevent error below
      // The target table 'tableName' of the DML statement cannot have any enabled triggers if the statement contains an OUTPUT clause without INTO clause.
      hasTrigger: true,
      indexes: [
        {
          unique: true,
          name: this.indexName,
          fields: [
            StringUtils.toSnakeCase('idempotencyKey' satisfies keyof IOutboxEvent),
            StringUtils.toSnakeCase('eventType' satisfies keyof IOutboxEvent)
          ],
          where: {
            status: {
              // [Op.in]: [OutboxEventStatus.pending, OutboxEventStatus.processing]
              [Op.in]: [OutboxEventStatus.valid,]
            },
          }
        }
      ],
      // pra usar os hooks com uma conexao multibanco preciso dos datasources, estes por sua vez precisam dos MODELS especificos da conexao em questao, no entanto nao tenho como acessa-los daqui
      hooks: {
        afterCreate: async function (_instance: Model<IOutboxEvent, IOutboxEvent>, _options: CreateOptions<InferAttributes<Model<IOutboxEvent>, { omit: never; }>>) {
          // instance.CHILDREN sempre vem undefined
        },
        afterUpdate: function (_instance: Model<IOutboxEvent>, _options: InstanceUpdateOptions<InferAttributes<Model<IOutboxEvent>, { omit: never; }>>) {
          // instance.CHILDREN sempre vem undefined
        },
        beforeDestroy: async function (_instance: Model<IOutboxEvent>, _options: InstanceDestroyOptions) {

        }
      }
    })

    return model
  }

  associate = (
    outboxEventsModel: ModelDefined<TOutboxEvent, TOutboxEvent>,
    outboxEventListenerProcessesModel: ModelDefined<IOutboxEventListenerProcess, IOutboxEventListenerProcess>,
  ) => {
    SequelizeUtils.createHasManyAssociation(outboxEventsModel, outboxEventListenerProcessesModel, {
      as: 'listenerProcesses',
      foreignKey: 'outboxEventId',
      sourceKey: 'id',
      onDelete: 'CASCADE',
      onUpdate: 'CASCADE',
      hooks: true,
    })
  }

  async makeNotify(sequelize: Sequelize) {
    await sequelize.query(`
      CREATE OR REPLACE FUNCTION ${this.funcName}() RETURNS TRIGGER AS $$
      BEGIN
          PERFORM pg_notify(
              '${this.channelName}',
              json_build_object('id', NEW.id, 'event_type', NEW.event_type)::text
          );
          RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
      `)

    await sequelize.query(`
      DROP TRIGGER IF EXISTS ${this.triggerName} ON ${this.tableName};
      CREATE TRIGGER ${this.triggerName}
          AFTER INSERT ON ${this.tableName}
          FOR EACH ROW
          EXECUTE FUNCTION ${this.funcName}();
      `)
  }
}

export const outboxEventModel = new OutboxEventModel({
  sufix: 'dc',
  eventTypes: [
    OutboxEventType.userCreated,
    OutboxEventType.userUpdated,
    OutboxEventType.workgroupCreated,
    OutboxEventType.workgroupRemoved,
  ]
})

export class OutboxEventListenerProcessModel<
  TOutboxEvent extends IOutboxEvent<any, any> = IOutboxEvent,
> {
  modelName: string
  tableName: string
  indexName: string

  constructor(args: {
    sufix: string
  }) {
    // this.modelName = StringUtils.isNotEmpty(args?.sufix) ? `outboxEventModel_${args!.sufix}` : 'outboxEventModel'
    // this.tableName = StringUtils.isNotEmpty(args?.sufix) ? `outbox_events_${args!.sufix}` : 'outbox_events'
    // this.indexName = StringUtils.isNotEmpty(args?.sufix) ? `idx_o_e_l_p_list_event_${args!.sufix}` : 'idx_o_e_l_p_list_event'
    this.modelName = `outboxEventModel_${args!.sufix}`
    this.tableName = `outbox_events_${args!.sufix}`
    this.indexName = `idx_o_e_l_p_list_event_${args!.sufix}`
  }

  init = (sequelize: Sequelize) => {
    // https://chatgpt.com/share/6a88f009-5a50-83e9-9b7a-073e77883f6c
    // public define<M extends Model, TAttributes = Attributes<M>>
    // os dois generics têm papéis diferentes:
    // M: qual é o tipo/classe do Model que será retornado
    // TAttributes: quais são os atributos da tabela/model
    const model: ModelDefined<IOutboxEventListenerProcess, IOutboxEventListenerProcess> = sequelize.define<any, IOutboxEventListenerProcess>(this.modelName, {
      id: {
        primaryKey: true,
        type: DataTypes.UUID,
        allowNull: false,
        unique: true,
        defaultValue: uuidv7
      },
      listenerId: {
        type: DataTypes.STRING,
        allowNull: false,
        field: StringUtils.toSnakeCase('listenerId' satisfies keyof IOutboxEventListenerProcess),
      },
      outboxEventId: {
        type: DataTypes.UUID,
        allowNull: false,
        field: StringUtils.toSnakeCase('outboxEventId' satisfies keyof IOutboxEventListenerProcess),
      },
      status: {
        type: DataTypes.TEXT,
        allowNull: false,
        defaultValue: OutboxEventListenerProcessStatus.processing,
        validate: {
          isIn: [[
            // OutboxEventListenerProcessStatus.pending,
            OutboxEventListenerProcessStatus.processing,
            OutboxEventListenerProcessStatus.processed,
            OutboxEventListenerProcessStatus.failed,
          ]],
        },
      },
      createdAt: {
        type: DataTypes.DATE,
        allowNull: false,
        // defaultValue: DataTypes.NOW,
        defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
        field: StringUtils.toSnakeCase('createdAt' satisfies keyof IOutboxEventListenerProcess),
      },
      processedAt: {
        type: DataTypes.DATE,
        allowNull: true,
        field: StringUtils.toSnakeCase('processedAt' satisfies keyof IOutboxEventListenerProcess),
      },
      retryCount: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
        field: StringUtils.toSnakeCase('retryCount' satisfies keyof IOutboxEventListenerProcess),
      },
      message: {
        type: DataTypes.TEXT,
        allowNull: true,
        field: StringUtils.toSnakeCase('message' satisfies keyof IOutboxEventListenerProcess),
      },
      correlationId: {
        type: DataTypes.UUID,
        allowNull: true,
        field: StringUtils.toSnakeCase('correlationId' satisfies keyof IOutboxEventListenerProcess),
      },
    }, {
      timestamps: false,
      tableName: this.tableName,
      // prevent error below
      // The target table 'tableName' of the DML statement cannot have any enabled triggers if the statement contains an OUTPUT clause without INTO clause.
      hasTrigger: true,
      indexes: [
        {
          unique: true,
          name: this.indexName,
          fields: [
            StringUtils.toSnakeCase('listenerId' satisfies keyof IOutboxEventListenerProcess),
            StringUtils.toSnakeCase('outboxEventId' satisfies keyof IOutboxEventListenerProcess)
          ],
        }
      ],
      // pra usar os hooks com uma conexao multibanco preciso dos datasources, estes por sua vez precisam dos MODELS especificos da conexao em questao, no entanto nao tenho como acessa-los daqui
      hooks: {
        afterCreate: async function (_instance: Model<IOutboxEvent, IOutboxEvent>, _options: CreateOptions<InferAttributes<Model<IOutboxEvent>, { omit: never; }>>) {
          // instance.CHILDREN sempre vem undefined
        },
        afterUpdate: function (_instance: Model<IOutboxEvent>, _options: InstanceUpdateOptions<InferAttributes<Model<IOutboxEvent>, { omit: never; }>>) {
          // instance.CHILDREN sempre vem undefined
        },
        beforeDestroy: async function (_instance: Model<IOutboxEvent>, _options: InstanceDestroyOptions) {

        }
      }
    })

    return model
  }

  associate = (
    outboxEventListenerProcessesModel: ModelDefined<IOutboxEventListenerProcess, IOutboxEventListenerProcess>,
    outboxEventsModel: ModelDefined<TOutboxEvent, TOutboxEvent>,
  ) => {
    SequelizeUtils.createBelongsToAssociation(outboxEventListenerProcessesModel, outboxEventsModel, {
      as: 'outboxEvent',
      foreignKey: 'outboxEventId',
      targetKey: 'id',
      onDelete: 'NO ACTION',
      onUpdate: 'NO ACTION',
    })
  }
}

export const outboxEventListenerProcessModel = new OutboxEventListenerProcessModel({
  sufix: 'dc'
})
