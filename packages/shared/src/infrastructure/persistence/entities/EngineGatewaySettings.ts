import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'engine_gateway_settings', schema: 'main' })
export class EngineGatewaySettings {
  @PrimaryColumn({ type: 'text' })
  id!: string;

  @Column({ name: 'default_gateway_base_url', type: 'text', nullable: true })
  defaultGatewayBaseUrl!: string | null;

  @Column({ name: 'example_gateway_engine_path', type: 'text', nullable: true })
  exampleGatewayEnginePath!: string | null;
}
